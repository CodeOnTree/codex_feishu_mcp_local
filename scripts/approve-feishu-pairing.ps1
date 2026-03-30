param(
    [Parameter(Mandatory = $true)]
    [string]$Code,
    [string]$Remark = "",
    [string]$PairingsPath = "",
    [string]$MappingsPath = ""
)

$ErrorActionPreference = "Stop"

$RepoRoot = Split-Path -Parent $PSScriptRoot
if ([string]::IsNullOrWhiteSpace($PairingsPath)) {
    $PairingsPath = Join-Path $RepoRoot 'workspace\feishu_mcp_bot\output\lark-pairings.json'
}
if ([string]::IsNullOrWhiteSpace($MappingsPath)) {
    $MappingsPath = Join-Path $RepoRoot 'workspace\feishu_mcp_bot\output\lark-chat-mapping.json'
}

function Read-JsonFile {
    param([string]$Path,[string]$FallbackJson)
    if (!(Test-Path -LiteralPath $Path)) { return ($FallbackJson | ConvertFrom-Json) }
    $raw = Get-Content -LiteralPath $Path -Encoding UTF8 -Raw
    if ([string]::IsNullOrWhiteSpace($raw)) { return ($FallbackJson | ConvertFrom-Json) }
    return ($raw | ConvertFrom-Json)
}

function Write-JsonFile {
    param([string]$Path,[object]$Data)
    $dir = Split-Path -Parent $Path
    if ($dir -and !(Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
    $json = $Data | ConvertTo-Json -Depth 10
    [System.IO.File]::WriteAllText($Path, $json + [Environment]::NewLine, [System.Text.UTF8Encoding]::new($false))
}

function Set-Entry {
    param([object]$Container,[string]$Name,[object]$Value)
    if ($null -eq $Container.PSObject.Properties[$Name]) {
        $Container | Add-Member -NotePropertyName $Name -NotePropertyValue $Value
    } else {
        $Container.PSObject.Properties[$Name].Value = $Value
    }
}

$normalizedCode = $Code.Trim().ToUpperInvariant()
$pairings = Read-JsonFile -Path $PairingsPath -FallbackJson '{"pairings":{}}'
$mappings = Read-JsonFile -Path $MappingsPath -FallbackJson '{"users":{}}'

if ($null -eq $pairings.pairings.PSObject.Properties[$normalizedCode]) {
    throw "Pairing code not found: $normalizedCode"
}

$currentPairing = $pairings.pairings.$normalizedCode
$now = [DateTimeOffset]::Now.ToUnixTimeMilliseconds()
if ([string]$currentPairing.status -eq 'pending' -and [double]$currentPairing.expiresAt -le $now) {
    throw "Pairing code expired: $normalizedCode"
}

$approvedAt = if ($currentPairing.approvedAt) { [int64]$currentPairing.approvedAt } else { $now }
$effectiveRemark = if (![string]::IsNullOrWhiteSpace($Remark)) { $Remark.Trim() } elseif ($currentPairing.remark) { [string]$currentPairing.remark } else { "" }

$newPairing = [ordered]@{
    provider   = 'feishu'
    code       = $normalizedCode
    openId     = [string]$currentPairing.openId
    chatId     = [string]$currentPairing.chatId
    status     = 'approved'
    createdAt  = [int64]$currentPairing.createdAt
    approvedAt = $approvedAt
    expiresAt  = [int64]$currentPairing.expiresAt
}
if ($effectiveRemark) { $newPairing.remark = $effectiveRemark }
Set-Entry -Container $pairings.pairings -Name $normalizedCode -Value ([pscustomobject]$newPairing)

$openId = [string]$currentPairing.openId
$currentUser = if ($null -ne $mappings.users.PSObject.Properties[$openId]) { $mappings.users.$openId } else { $null }
$lastSeenAt = if ($currentUser -and $currentUser.lastSeenAt) { [int64]$currentUser.lastSeenAt } else { $now }

$newUser = [ordered]@{
    openId     = $openId
    provider   = 'feishu'
    chatId     = [string]$currentPairing.chatId
    lastSeenAt = $lastSeenAt
    approvedAt = $approvedAt
}
if ($currentUser -and $currentUser.name) { $newUser.name = [string]$currentUser.name }
if ($effectiveRemark) { $newUser.remark = $effectiveRemark }
Set-Entry -Container $mappings.users -Name $openId -Value ([pscustomobject]$newUser)

Write-JsonFile -Path $PairingsPath -Data $pairings
Write-JsonFile -Path $MappingsPath -Data $mappings

[ordered]@{
    ok           = $true
    code         = $normalizedCode
    status       = 'approved'
    openId       = $openId
    chatId       = [string]$currentPairing.chatId
    remark       = if ($effectiveRemark) { $effectiveRemark } else { "" }
    approvedAt   = $approvedAt
    mappingsPath = $MappingsPath
    pairingsPath = $PairingsPath
} | ConvertTo-Json -Depth 6

