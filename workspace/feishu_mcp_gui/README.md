# Feishu MCP GUI (Go)

Windows GUI tool to replace the daily usage of:

- `scripts/start-feishu-bot.ps1`
- `scripts/monitor-feishu-bot.ps1`

## What It Does

- Start bot process (`npm.cmd run dev`) in `feishu_mcp_bot`
- Restart existing bot processes
- Wait for port readiness (default: `3000`)
- Run monitor checks:
  - bot process presence
  - port listening
  - HTTP check (`http://127.0.0.1:<port>/`)
  - `.env` existence and required keys
  - MCP Node path and CLI path
  - optional `mcp --help` check
- Show full status and execution logs in the GUI

## Platform

- Windows only
- macOS/Linux users should use the shell scripts in the repository root instead of this GUI

## Run

```powershell
cd workspace/feishu_mcp_gui
go run .
```

Or run the built executable:

```powershell
workspace\feishu_mcp_gui\feishu_mcp_gui.exe
```

## Build

```powershell
cd workspace/feishu_mcp_gui
go build -ldflags="-H=windowsgui" -o feishu_mcp_gui.exe .
```

## Notes

- Default project root is derived from the executable location and points to `workspace/feishu_mcp_bot`.
- The app reads `.env` with UTF-8-safe parsing.
- The app auto-resolves `npm.cmd` from `LARK_MCP_NODE_PATH` (same folder as `node.exe`).
- This project vendors `github.com/lxn/walk` with a small startup tooltip tolerance patch for environments where `TTM_ADDTOOL` fails.
- Build with `-H=windowsgui` so the main app does not open a console window.
