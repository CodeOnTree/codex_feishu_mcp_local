param(
    [string]$Output = "feishu_mcp_gui.exe"
)

$ErrorActionPreference = "Stop"

$projectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
Push-Location $projectRoot
try {
    go build -buildvcs=false -ldflags="-H=windowsgui" -o $Output .
} finally {
    Pop-Location
}
