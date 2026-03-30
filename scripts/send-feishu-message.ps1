param(
    [Parameter(Mandatory = $true)]
    [string]$Target,
    [Parameter(Mandatory = $true)]
    [string]$Text,
    [string]$EnvPath = "",
    [string]$MappingsPath = ""
)

$ErrorActionPreference = "Stop"

$RepoRoot = Split-Path -Parent $PSScriptRoot
if ([string]::IsNullOrWhiteSpace($EnvPath)) {
    $EnvPath = Join-Path $RepoRoot 'workspace\feishu_mcp_bot\.env'
}
if ([string]::IsNullOrWhiteSpace($MappingsPath)) {
    $MappingsPath = Join-Path $RepoRoot 'workspace\feishu_mcp_bot\output\lark-chat-mapping.json'
}

function Read-DotEnv {
    param([string]$Path)
    $map = @{}
    foreach ($line in Get-Content -LiteralPath $Path -Encoding UTF8) {
        $trimmed = $line.Trim()
        if ([string]::IsNullOrWhiteSpace($trimmed)) { continue }
        if ($trimmed.StartsWith("#")) { continue }
        $idx = $trimmed.IndexOf("=")
        if ($idx -lt 1) { continue }
        $map[$trimmed.Substring(0, $idx).Trim()] = $trimmed.Substring($idx + 1).Trim()
    }
    return $map
}

function Read-JsonFile {
    param([string]$Path,[string]$FallbackJson)
    if (!(Test-Path -LiteralPath $Path)) { return ($FallbackJson | ConvertFrom-Json) }
    $raw = Get-Content -LiteralPath $Path -Encoding UTF8 -Raw
    if ([string]::IsNullOrWhiteSpace($raw)) { return ($FallbackJson | ConvertFrom-Json) }
    return ($raw | ConvertFrom-Json)
}

function Resolve-PathLike {
    param([string]$BaseDir,[string]$Value)
    if ([string]::IsNullOrWhiteSpace($Value)) { return "" }
    if ([System.IO.Path]::IsPathRooted($Value)) { return $Value }
    return [System.IO.Path]::GetFullPath((Join-Path $BaseDir $Value))
}

$envMap = Read-DotEnv -Path $EnvPath
$mappings = Read-JsonFile -Path $MappingsPath -FallbackJson '{"users":{}}'
$normalizedTarget = $Target.Trim()

$matches = @()
foreach ($prop in $mappings.users.PSObject.Properties) {
    $user = $prop.Value
    if (-not $user.chatId) { continue }
    if ($user.remark -eq $normalizedTarget -or $user.openId -eq $normalizedTarget -or $user.chatId -eq $normalizedTarget) {
        $matches += $user
    }
}
if ($matches.Count -eq 0) { throw "Target not found in recipient mapping: $normalizedTarget" }
if ($matches.Count -gt 1) {
    $ids = ($matches | ForEach-Object { $_.openId }) -join ", "
    throw "Target is ambiguous: $normalizedTarget. Matching openIds: $ids"
}

$recipient = $matches[0]
$domain = $envMap['LARK_DOMAIN'].TrimEnd('/')
$tokenResp = Invoke-RestMethod -Method Post -Uri "$domain/open-apis/auth/v3/tenant_access_token/internal" -ContentType 'application/json; charset=utf-8' -Body (@{
    app_id     = $envMap['APP_ID']
    app_secret = $envMap['APP_SECRET']
} | ConvertTo-Json)

if ($tokenResp.code -ne 0 -or [string]::IsNullOrWhiteSpace($tokenResp.tenant_access_token)) {
    throw "Failed to get tenant access token: $($tokenResp | ConvertTo-Json -Depth 8)"
}

$messageResp = Invoke-RestMethod -Method Post -Uri "$domain/open-apis/im/v1/messages?receive_id_type=chat_id" -ContentType 'application/json; charset=utf-8' -Headers @{
    Authorization = "Bearer $($tokenResp.tenant_access_token)"
} -Body (@{
    receive_id = [string]$recipient.chatId
    msg_type   = 'text'
    content    = (@{ text = $Text } | ConvertTo-Json -Compress)
} | ConvertTo-Json -Compress)

if ($messageResp.code -ne 0) {
    throw "Failed to send message: $($messageResp | ConvertTo-Json -Depth 8)"
}

[ordered]@{
    ok         = $true
    target     = $normalizedTarget
    openId     = [string]$recipient.openId
    chatId     = [string]$recipient.chatId
    remark     = if ($recipient.remark) { [string]$recipient.remark } else { "" }
    messageId  = [string]$messageResp.data.message_id
    createTime = [string]$messageResp.data.create_time
} | ConvertTo-Json -Depth 6

