# codex_feishu_mcp_local

这是一个 Feishu Bot + MCP + Codex Bridge 工作区。

## 当前能力

- 普通文本消息可以直接走 Codex bridge，不再强依赖 `/codex` 前缀。
- 图片消息可以从飞书消息资源下载后，以多模态输入转给 bridge 模型。
- `/codex` 仍然保留，适合显式桥接调用；`/codex-reset`、`/codex-model`、`/codex-dir` 也仍可用。
- `/clear` 会同时清理普通聊天上下文和 bridge 会话状态。

## 仓库结构

- `SKILL.md`: Codex Skill 说明
- `agents/openai.yaml`: Skill 元数据
- `scripts/`: 运维脚本，包含 Windows PowerShell 和 macOS/Linux shell 版本
- `workspace/feishu_mcp_bot`: Node.js 飞书 Bot 项目
- `workspace/feishu_mcp_gui`: Windows GUI 控制台
- `workspace/output/lark-mcp-local-runtime`: 本地 MCP 运行时分发包
- `references/`: 参考文档

## 平台支持

- `workspace/feishu_mcp_bot`: 设计为支持 Windows 和 macOS/Linux
- `scripts/*.ps1`: Windows 优先
- `scripts/*.sh`: macOS/Linux 优先
- `workspace/feishu_mcp_gui`: 仅支持 Windows，依赖 `github.com/lxn/walk`

## 快速开始

1. 复制 `workspace/feishu_mcp_bot/.env.example` 为 `workspace/feishu_mcp_bot/.env`
2. 填入你自己的 Feishu 和 OpenAI 配置
3. 安装 `workspace/feishu_mcp_bot` 依赖
4. 启动 Bot

Windows:

```powershell
powershell -ExecutionPolicy Bypass -File ".\scripts\start-feishu-bot.ps1" -Restart
```

macOS/Linux:

```bash
bash ./scripts/start-feishu-bot.sh --restart
```

5. 执行巡检

Windows:

```powershell
powershell -ExecutionPolicy Bypass -File ".\scripts\monitor-feishu-bot.ps1" -RunMcpHelpCheck
```

macOS/Linux:

```bash
bash ./scripts/monitor-feishu-bot.sh --run-mcp-help-check
```

## 飞书机器人配置指导（5 分钟版）

推荐按这个顺序配置：

1. 在飞书开放平台创建一个自建应用
2. 开启机器人能力
3. 配置本仓库需要的 API 权限
4. 配置 OAuth 回调地址：`http://localhost:3000/callback`
5. 选择事件订阅方式
   - 飞书中国区：优先使用长连接
   - Lark 国际版或公网回调场景：使用 Webhook
6. 至少订阅事件 `im.message.receive_v1`
7. 在本地先启动 bot，再回到开放平台测试订阅
8. 把机器人拉进一个会话，发一条消息验证整条链路

如果你需要图片理解，还要额外确认：

- 飞书应用具备读取消息资源所需的权限
- `CODEX_BRIDGE_MODEL` / `CODEX_BRIDGE_BASE_URL` 背后的模型服务支持图片输入

如果你使用 Webhook 模式，请把事件回调地址配置成：

```text
http://<your_public_domain>/webhook/event
```

如果你只想先快速排查是否配对正确，优先检查这 4 项：

- 机器人能力是否已开启
- 权限是否已申请并生效
- OAuth 回调地址是否正确
- `im.message.receive_v1` 是否已订阅

## Pairing 与主动发消息

审批 pairing：

Windows:

```powershell
powershell -ExecutionPolicy Bypass -File ".\scripts\approve-feishu-pairing.ps1" -Code YOUR_CODE -Remark 我
```

macOS/Linux:

```bash
bash ./scripts/approve-feishu-pairing.sh --code YOUR_CODE --remark 我
```

主动发消息：

Windows:

```powershell
powershell -ExecutionPolicy Bypass -File ".\scripts\send-feishu-message.ps1" -Target 我 -Text "你好。"
```

macOS/Linux:

```bash
bash ./scripts/send-feishu-message.sh --target 我 --text "你好。"
```

## Feishu Bot 权限示例

下面是一组偏“功能较全”的飞书 Bot 权限示例，适合当前这个仓库里已经接入的常见能力：

- 消息收发
- 群聊与会话读取
- 文档 / 知识库读取与创建
- 多维表格（Base）读写
- 表格（Sheets）读写
- pairing、主动发消息、以 bot 身份发消息

注意：

- 这不是“最小权限集”，而是“当前仓库可用能力较完整的示例”。
- 实际发布时，建议按你真正启用的功能继续收缩权限。
- `tenant` 是应用身份权限，`user` 是用户授权后的用户态权限。

```json
{
  "scopes": {
    "tenant": [
      "base:app:copy",
      "base:app:create",
      "base:app:read",
      "base:app:update",
      "bitable:app",
      "bitable:app:readonly",
      "contact:user.id:readonly",
      "docs:document:import",
      "docx:document",
      "docx:document:readonly",
      "drive:drive",
      "im:chat",
      "im:chat.members:read",
      "im:chat:create",
      "im:chat:read",
      "im:chat:readonly",
      "im:message",
      "im:message.p2p_msg:readonly",
      "im:message.reactions:write_only",
      "im:message:readonly",
      "im:message:send_as_bot",
      "sheets:spreadsheet",
      "sheets:spreadsheet.meta:read",
      "sheets:spreadsheet.meta:write_only",
      "sheets:spreadsheet:create",
      "sheets:spreadsheet:read",
      "sheets:spreadsheet:readonly",
      "sheets:spreadsheet:write_only",
      "vc:meeting:readonly",
      "wiki:wiki",
      "wiki:wiki:readonly"
    ],
    "user": [
      "base:app:create",
      "base:field:read",
      "base:record:create",
      "base:record:retrieve",
      "base:record:update",
      "base:table:create",
      "base:table:read",
      "bitable:app",
      "docs:document.media:upload",
      "docs:permission.member:create",
      "docx:document:create",
      "docx:document:readonly",
      "offline_access",
      "search:docs:read"
    ]
  }
}
```

如果你要走“更保守的最小权限”策略，可以先保留这几类再逐步扩展：

- `im:message`
- `im:message:send_as_bot`
- `im:message:readonly`
- `im:chat:read`
- `im:chat.members:read`
- `contact:user.id:readonly`
- `offline_access`

## GUI 说明

GUI 位于 `workspace/feishu_mcp_gui`，仅支持 Windows。

构建命令：

```powershell
powershell -ExecutionPolicy Bypass -File ".\workspace\feishu_mcp_gui\build-feishu-gui.ps1"
```

macOS/Linux 请不要尝试构建这个 GUI，改用脚本和日志方式操作 Bot。

## 说明

- `workspace/feishu_mcp_bot/.env.example` 里的 `CODEX_WORKDIR` / `CODEX_WORKDIR_ROOTS` 仍然只是示例，请替换成你自己的业务目录。
- 仓库中的脚本已经改成仓库相对路径，不依赖作者本机的 Skill 目录。
- macOS/Linux 脚本依赖 `bash`、`curl`、`node`、`ps`、`grep`、`lsof`、`nohup` 在 PATH 中可用。
- 这些 shell 脚本已经补齐，但当前是在 Windows 工作区里完成的，没有在真实 macOS 上做过端到端联调。
