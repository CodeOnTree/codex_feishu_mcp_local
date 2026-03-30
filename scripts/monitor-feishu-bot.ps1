param(
    [string]$ProjectRoot = "",
    [int]$Port = 3000,
    [string]$TargetHost = "127.0.0.1",
    [switch]$RunMcpHelpCheck
)

$ErrorActionPreference = "Stop"

$RepoRoot = Split-Path -Parent $PSScriptRoot
if ([string]::IsNullOrWhiteSpace($ProjectRoot)) {
    $ProjectRoot = Join-Path $RepoRoot 'workspace\feishu_mcp_bot'
}

function Write-Status {
    param([string]$Name,[string]$Result,[string]$Detail)
    "{0,-22} {1,-8} {2}" -f $Name, $Result, $Detail
}

function Read-DotEnv {
    param([string]$Path)
    $map = @{}
    if (!(Test-Path $Path)) { return $map }
    Get-Content -Path $Path -Encoding UTF8 | ForEach-Object {
        $line = $_.Trim()
        if ([string]::IsNullOrWhiteSpace($line)) { return }
        if ($line.StartsWith("#")) { return }
        $idx = $line.IndexOf("=")
        if ($idx -lt 1) { return }
        $map[$line.Substring(0, $idx).Trim()] = $line.Substring($idx + 1).Trim()
    }
    return $map
}

function Resolve-PathLike {
    param([string]$BaseDir,[string]$Value)
    if ([string]::IsNullOrWhiteSpace($Value)) { return "" }
    if ([System.IO.Path]::IsPathRooted($Value)) { return $Value }
    return [System.IO.Path]::GetFullPath((Join-Path $BaseDir $Value))
}

function Test-CommandOrPath {
    param([string]$Value)
    if ([string]::IsNullOrWhiteSpace($Value)) { return $false }
    if (Test-Path $Value) { return $true }
    $cmd = Get-Command $Value -ErrorAction SilentlyContinue
    return $null -ne $cmd
}

$envFile = Join-Path $ProjectRoot ".env"
$envMap = Read-DotEnv -Path $envFile
$targetUrl = "http://$TargetHost`:$Port/"

Write-Output "==== Feishu Bot Monitor ===="
Write-Output "ProjectRoot: $ProjectRoot"
Write-Output "Time: $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')"
Write-Output ""

$projectRootLower = $ProjectRoot.ToLowerInvariant()
$processes = @(Get-CimInstance Win32_Process | Where-Object {
    $_.Name -match "node|cmd" -and
    $_.CommandLine -and
    $_.CommandLine -match "ts-node src/app.ts|npm\\.cmd run dev|feishu_mcp_bot" -and
    $_.CommandLine.ToLowerInvariant().Contains($projectRootLower)
})
$hasBotProc = $processes.Count -gt 0
Write-Output (Write-Status -Name "BotProcess" -Result ($(if ($hasBotProc) { "OK" } else { "FAIL" })) -Detail ("count=" + $processes.Count))
if ($hasBotProc) {
    Write-Output ("  PID: " + (($processes | Select-Object -ExpandProperty ProcessId) -join ","))
}

$portLine = netstat -ano | Select-String ":$Port\s+.*LISTENING"
$portOk = $null -ne $portLine
Write-Output (Write-Status -Name "PortListening" -Result ($(if ($portOk) { "OK" } else { "FAIL" })) -Detail ("port=$Port"))
if ($portOk) { Write-Output ("  " + ($portLine | Select-Object -First 1).Line.Trim()) }

$httpOk = $false
$httpDetail = ""
try {
    $resp = Invoke-WebRequest -Uri $targetUrl -UseBasicParsing -TimeoutSec 5
    $httpOk = $resp.StatusCode -ge 200 -and $resp.StatusCode -lt 500
    $httpDetail = "status=" + $resp.StatusCode
} catch { $httpDetail = $_.Exception.Message }
Write-Output (Write-Status -Name "HttpCheck" -Result ($(if ($httpOk) { "OK" } else { "FAIL" })) -Detail $httpDetail)

Write-Output (Write-Status -Name ".envFile" -Result ($(if (Test-Path $envFile) { "OK" } else { "FAIL" })) -Detail $envFile)

$requiredKeys = @("APP_ID","APP_SECRET","LARK_DOMAIN","OPENAI_MODEL","OPENAI_BASE_URL","LARK_MCP_NODE_PATH","LARK_MCP_LOCAL_CLI")
foreach ($k in $requiredKeys) {
    $ok = $envMap.ContainsKey($k) -and ![string]::IsNullOrWhiteSpace($envMap[$k])
    Write-Output (Write-Status -Name ("env:" + $k) -Result ($(if ($ok) { "OK" } else { "FAIL" })) -Detail ($(if ($ok) { "set" } else { "missing" })))
}

$authStorePath = Resolve-PathLike -BaseDir $ProjectRoot -Value $envMap["LARK_AUTH_STATE_FILE"]
if ($authStorePath) {
    Write-Output (Write-Status -Name "auth-store-file" -Result ($(if (Test-Path $authStorePath) { "OK" } else { "INFO" })) -Detail $authStorePath)
}

$nodePath = Resolve-PathLike -BaseDir $ProjectRoot -Value $envMap["LARK_MCP_NODE_PATH"]
$cliPath = Resolve-PathLike -BaseDir $ProjectRoot -Value $envMap["LARK_MCP_LOCAL_CLI"]
$nodeExists = Test-CommandOrPath $nodePath
$cliExists = Test-Path $cliPath
Write-Output (Write-Status -Name "McpNodePath" -Result ($(if ($nodeExists) { "OK" } else { "FAIL" })) -Detail $nodePath)
Write-Output (Write-Status -Name "McpCliPath" -Result ($(if ($cliExists) { "OK" } else { "FAIL" })) -Detail $cliPath)

if ($RunMcpHelpCheck -and $nodeExists -and $cliExists) {
    try {
        $helpOut = & $nodePath $cliPath mcp --help 2>&1
        $ok = $LASTEXITCODE -eq 0
        Write-Output (Write-Status -Name "McpHelpCheck" -Result ($(if ($ok) { "OK" } else { "FAIL" })) -Detail ("exit=" + $LASTEXITCODE))
        if ($helpOut) {
            Write-Output ("  " + ($helpOut | Select-Object -First 1))
        }
    } catch {
        Write-Output (Write-Status -Name "McpHelpCheck" -Result "FAIL" -Detail $_.Exception.Message)
    }
}

Write-Output ""
$ready = $hasBotProc -and $portOk -and $httpOk -and $nodeExists -and $cliExists -and ($envMap.ContainsKey("OPENAI_API_KEY") -and ![string]::IsNullOrWhiteSpace($envMap["OPENAI_API_KEY"]))
if ($ready) {
    Write-Output "Summary: READY (can chat in Feishu after platform-side bot permissions/subscriptions are configured)."
    exit 0
}
Write-Output "Summary: NOT READY (see FAIL/missing items above)."
exit 1

