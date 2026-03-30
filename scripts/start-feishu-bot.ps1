param(
    [string]$ProjectRoot = "",
    [int]$Port = 3000,
    [int]$StartupTimeoutSec = 25,
    [switch]$Restart
)

$ErrorActionPreference = "Stop"

$RepoRoot = Split-Path -Parent $PSScriptRoot
if ([string]::IsNullOrWhiteSpace($ProjectRoot)) {
    $ProjectRoot = Join-Path $RepoRoot 'workspace\feishu_mcp_bot'
}

function Read-DotEnv {
    param([string]$Path)
    $map = @{}
    if (!(Test-Path $Path)) {
        return $map
    }
    Get-Content -Path $Path -Encoding UTF8 | ForEach-Object {
        $line = $_.Trim()
        if ([string]::IsNullOrWhiteSpace($line)) { return }
        if ($line.StartsWith("#")) { return }
        $idx = $line.IndexOf("=")
        if ($idx -lt 1) { return }
        $k = $line.Substring(0, $idx).Trim()
        $v = $line.Substring($idx + 1).Trim()
        $map[$k] = $v
    }
    return $map
}

function Resolve-PathLike {
    param(
        [string]$BaseDir,
        [string]$Value
    )
    if ([string]::IsNullOrWhiteSpace($Value)) {
        return ""
    }
    if ([System.IO.Path]::IsPathRooted($Value)) {
        return $Value
    }
    return [System.IO.Path]::GetFullPath((Join-Path $BaseDir $Value))
}

function Resolve-NpmCmd {
    param([string]$ProjectRoot)
    $envMap = Read-DotEnv -Path (Join-Path $ProjectRoot ".env")
    $nodePath = Resolve-PathLike -BaseDir $ProjectRoot -Value $envMap["LARK_MCP_NODE_PATH"]
    if ($nodePath -and (Test-Path $nodePath)) {
        $candidate = Join-Path (Split-Path -Parent $nodePath) "npm.cmd"
        if (Test-Path $candidate) {
            return $candidate
        }
    }
    $cmd = Get-Command npm.cmd -ErrorAction SilentlyContinue
    if ($cmd) {
        return $cmd.Source
    }
    return "npm.cmd"
}

function Get-BotProcesses {
    param([string]$Root)
    $rootLower = $Root.ToLowerInvariant()
    Get-CimInstance Win32_Process | Where-Object {
        $_.Name -match "node|cmd" -and
        $_.CommandLine -and
        $_.CommandLine -match "ts-node src/app.ts|npm\\.cmd run dev|feishu_mcp_bot" -and
        $_.CommandLine.ToLowerInvariant().Contains($rootLower)
    }
}

function Is-PortListening {
    param([int]$TargetPort)
    return $null -ne (netstat -ano | Select-String ":$TargetPort\s+.*LISTENING")
}

$monitorScript = Join-Path $PSScriptRoot "monitor-feishu-bot.ps1"

if (!(Test-Path $ProjectRoot)) {
    throw "Project root not found: $ProjectRoot"
}
if (!(Test-Path (Join-Path $ProjectRoot "package.json"))) {
    throw "package.json not found under: $ProjectRoot"
}

Write-Output "==== Feishu Bot Starter ===="
Write-Output "ProjectRoot: $ProjectRoot"
Write-Output "Time: $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')"
Write-Output ""

$existing = @(Get-BotProcesses -Root $ProjectRoot)
if ($Restart -and $existing.Count -gt 0) {
    Write-Output "Restart requested. Stopping existing processes..."
    foreach ($p in $existing) {
        Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
    }
    Start-Sleep -Seconds 1
    $existing = @(Get-BotProcesses -Root $ProjectRoot)
}

if ($existing.Count -gt 0) {
    $pids = ($existing | Select-Object -ExpandProperty ProcessId) -join ","
    Write-Output "Bot is already running. PID: $pids"
} else {
    $logDir = Join-Path $ProjectRoot "logs"
    New-Item -ItemType Directory -Path $logDir -Force | Out-Null
    $outLog = Join-Path $logDir "bot.out.log"
    $errLog = Join-Path $logDir "bot.err.log"

    $npmCmd = Resolve-NpmCmd -ProjectRoot $ProjectRoot
    $cmd = "set ""PATH=$([System.IO.Path]::GetDirectoryName($npmCmd));%PATH%"" && ""$npmCmd"" run dev"
    $proc = Start-Process -FilePath "cmd.exe" `
        -ArgumentList "/c", $cmd `
        -WorkingDirectory $ProjectRoot `
        -RedirectStandardOutput $outLog `
        -RedirectStandardError $errLog `
        -PassThru

    Write-Output "Started bot process. PID: $($proc.Id)"
}

$ready = $false
for ($i = 0; $i -lt $StartupTimeoutSec; $i++) {
    if (Is-PortListening -TargetPort $Port) {
        $ready = $true
        break
    }
    Start-Sleep -Seconds 1
}

if ($ready) {
    Write-Output "Port $Port is listening."
} else {
    Write-Output "Port $Port did not become ready within ${StartupTimeoutSec}s."
}

if (Test-Path $monitorScript) {
    Write-Output ""
    Write-Output "Running monitor script..."
    $args = @("-ExecutionPolicy", "Bypass", "-File", $monitorScript, "-ProjectRoot", $ProjectRoot, "-Port", "$Port")
    if ($ready) {
        $args += "-RunMcpHelpCheck"
    }
    & powershell @args
    $monitorExit = $LASTEXITCODE
    Write-Output "Monitor exit code: $monitorExit"
    exit $monitorExit
}

if ($ready) {
    exit 0
}
exit 1

