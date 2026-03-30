---
name: feishu-mcp-local
description: Operate a local Feishu bot + MCP + Codex bridge on Windows. Use when the user asks for /codex, /exec, /ps, startup or monitor scripts, pairing approval with `pairing approve feishu CODE [remark]`, recipient mapping, active message sending, or troubleshooting for Feishu bot automation.
---

# Feishu Mcp Local

## Overview

Provide copy-ready commands for Feishu bot operations and explain how the bridge works.
Prefer Windows-compatible commands and concise operation steps.

## Configuration

Do not commit real secrets.

- `APP_ID`: set in `workspace/feishu_mcp_bot/.env`
- `APP_SECRET`: set in `workspace/feishu_mcp_bot/.env`
- default domain: `https://open.feishu.cn`

## Source Of Truth

When explaining command usage or bridge principles, use these files as source:

- `workspace/feishu_mcp_bot/src/controller/chat.ts`
- `workspace/feishu_mcp_bot/src/service/codex-bridge.ts`
- `workspace/feishu_mcp_bot/src/service/lark-pairing-store.ts`
- `workspace/feishu_mcp_bot/src/service/lark-recipient-store.ts`
- `workspace/feishu_mcp_bot/src/service/local-exec.ts`
- `workspace/feishu_mcp_bot/output/lark-pairings.json`
- `workspace/feishu_mcp_bot/output/lark-chat-mapping.json`
- `workspace/feishu_mcp_bot/.env`
- `scripts/start-feishu-bot.ps1`
- `scripts/monitor-feishu-bot.ps1`

## Daily Operations

Use these first when the user asks “怎么启动”, “怎么检查”, “现在能不能用”:

```powershell
powershell -ExecutionPolicy Bypass -File ".\scripts\start-feishu-bot.ps1" -Restart
powershell -ExecutionPolicy Bypass -File ".\scripts\monitor-feishu-bot.ps1" -RunMcpHelpCheck
```

## Feishu Command Reference

Return this list when the user asks for bot commands:

- direct plain text or image message: default to Codex bridge mode
- `/codex <问题>`: run Codex bridge
- `/codex-help`: show bridge command help
- `/codex-skills`: list detected local skills
- `/codex-reset`: reset bridge conversation state
- `/exec <cmd>`: run local `cmd.exe`
- `/ps <script>`: run local PowerShell
- `/exec-help`: show local execution command help
- `/clear`: clear both regular chat memory and Codex bridge session
- `pairing approve feishu <code> [remark]`: approve a pending Feishu recipient binding and optionally save a remark such as `我`

## Pairing Workflow

Use this flow when the user asks how to bind a Feishu account, how to approve a pairing code, or why the bot cannot decide who to send to.

1. Unapproved users who send a message receive a pairing notice with:
- `Your Feishu user id`
- `Pairing code`
- `pairing approve feishu <code>`
2. The bot owner sends `pairing approve feishu <code> [remark]` in a Feishu bot conversation.
3. The bot stores pending and approved pairing state in:
- `workspace/feishu_mcp_bot/output/lark-pairings.json`
- `workspace/feishu_mcp_bot/output/lark-chat-mapping.json`
4. Approved recipients are matched by `remark`, `openId`, and `chatId`.
5. If the user says “把我绑定成我”, prefer `pairing approve feishu <code> 我`.

Prefer these scripts for stable local handling instead of ad-hoc manual edits:

```powershell
powershell -ExecutionPolicy Bypass -File ".\scripts\approve-feishu-pairing.ps1" -Code YOUR_CODE -Remark 我
powershell -ExecutionPolicy Bypass -File ".\scripts\send-feishu-message.ps1" -Target 我 -Text "你好。"
```

Script responsibilities:

1. `approve-feishu-pairing.ps1`
- read `lark-pairings.json`
- validate code
- mark pairing as approved
- sync `lark-chat-mapping.json`
- support idempotent re-run
2. `send-feishu-message.ps1`
- resolve recipient by `remark`, `openId`, or `chatId`
- read app config from `workspace/feishu_mcp_bot/.env`
- request `tenant_access_token`
- send Feishu text message by `chat_id`

When the user reports pairing did not trigger, check these in order:

1. Confirm the bot process was restarted after code changes:
```powershell
powershell -ExecutionPolicy Bypass -File ".\scripts\start-feishu-bot.ps1" -Restart
```
2. Confirm mapping state is not still cached from an old process by reading:
```powershell
Get-Content -Encoding UTF8 ".\workspace\feishu_mcp_bot\output\lark-chat-mapping.json"
Get-Content -Encoding UTF8 ".\workspace\feishu_mcp_bot\output\lark-pairings.json"
```
3. If the user wants a clean restart of Feishu account matching, clear both files and restart the bot.

## Bridge Principle

Explain bridge in this fixed sequence:

1. Feishu event enters `ChatController`.
2. Direct plain text and image messages, and `/codex ...`, route into `CodexBridgeService`.
3. The bridge reads local skills from `CODEX_HOME/skills`, loads nearby `AGENTS.md` when present, and keeps local session history.
4. If the incoming message contains images, the controller downloads them from Feishu message resources and forwards them as multimodal input.
5. The bridge calls `POST {CODEX_BRIDGE_BASE_URL}/responses` with text and optional image input.
6. If the first line is `EXECUTE_POWERSHELL:` or `EXECUTE_CMD:`, the controller auto-runs the local command when auto-exec is enabled, then sends the execution result back to the model to continue the original task.

## Auto-Exec Protocol

When the user asks why `/codex` can directly execute commands, explain this protocol:

- model must return first line:
- `EXECUTE_POWERSHELL: <one-line command>`
- or `EXECUTE_CMD: <one-line command>`
- the controller parses the first line and dispatches to `LocalExecService`

## Environment Keys To Mention

When the user asks “.env 怎么填” for bridge operations, prioritize:

- `APP_ID`
- `APP_SECRET`
- `LARK_DOMAIN`
- `OPENAI_API_KEY`
- `OPENAI_BASE_URL`
- `OPENAI_MODEL`
- `LOCAL_EXEC_ENABLED`
- `LOCAL_EXEC_TIMEOUT_MS`
- `LOCAL_EXEC_MAX_OUTPUT_CHARS`
- `CODEX_BRIDGE_ENABLED`
- `CODEX_BRIDGE_AUTO_EXEC`
- `CODEX_HOME`
- `CODEX_BRIDGE_BASE_URL`
- `CODEX_BRIDGE_MODEL`
- `CODEX_BRIDGE_OWNER_OPEN_ID`
- `LARK_AUTH_STATE_FILE`
- `LARK_PAIRING_STATE_FILE`
- `LARK_CHAT_MAPPING_FILE`
- `LARK_MCP_NODE_PATH`
- `LARK_MCP_LOCAL_CLI`

When image understanding is requested, mention one extra caveat:

- the configured `CODEX_BRIDGE_MODEL` and backend behind `CODEX_BRIDGE_BASE_URL` must support image input

## MCP Quick Start Commands

Use these commands directly when the user asks to start or verify Feishu MCP:

```powershell
# Check Node and npm
node -v
npm -v

# Start MCP server via npx
npx -y @larksuiteoapi/lark-mcp mcp -a YOUR_APP_ID -s YOUR_APP_SECRET -d https://open.feishu.cn

# Login for user-scope APIs (OAuth)
npx -y @larksuiteoapi/lark-mcp login -a YOUR_APP_ID -s YOUR_APP_SECRET
```

Use this Windows fallback when `npx` is not in PATH but Node is installed:

```powershell
cmd /c npx -y @larksuiteoapi/lark-mcp mcp -a YOUR_APP_ID -s YOUR_APP_SECRET -d https://open.feishu.cn
```

## Response Pattern

1. Provide copy-ready commands first.
2. Then explain the bridge principle in 4-6 short steps.
3. Include a status check command using `scripts/monitor-feishu-bot.ps1` when relevant.
4. For bot reply format requests, include footer format: `[context used xxk  max xxk]`.
5. Use Chinese by default unless the user requests another language.
6. Avoid exposing real secrets.
