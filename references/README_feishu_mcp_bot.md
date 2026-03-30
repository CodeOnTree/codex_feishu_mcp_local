# 飞书机器人 MCP 接入（Codex 对话）

本仓库已新增一个可运行的 MCP 版飞书机器人子项目：

- `workspace/feishu_mcp_bot`

实现基于飞书官方 MCP 路线（`@larksuiteoapi/lark-mcp`）和官方 Bot 示例改造，默认模型已调整为 `gpt-5-codex`。

## 1. 环境准备

1. 安装 Node.js 20+（含 npm）。
2. 在飞书开放平台创建自建应用，开启机器人能力。
3. 准备以下配置：`APP_ID`、`APP_SECRET`、`OPENAI_API_KEY`。

## 2. 配置项目

在 `workspace/feishu_mcp_bot` 目录执行：

```powershell
cd workspace/feishu_mcp_bot
Copy-Item .env.example .env
```

编辑 `.env`：

```env
APP_ID=cli_xxx
APP_SECRET=xxx
LARK_DOMAIN=https://open.feishu.cn

OPENAI_API_KEY=sk-xxx
OPENAI_MODEL=gpt-5-codex
OPENAI_REASONING_EFFORT=default
OPENAI_BASE_URL=https://api.openai.com/v1

PORT=3000
```

## 3. 安装与启动

```powershell
npm install
npm run dev
```

说明：
- `npm run dev`：长连接模式（飞书推荐）。
- `npm run dev:webhook`：Webhook 模式（需要公网可访问地址）。

## 4. 飞书后台配置

1. 权限：至少包含消息接收/发送相关权限（示例清单见 `workspace/feishu_mcp_bot/README.md`）。
2. OAuth 回调地址：`http://localhost:3000/callback`。
3. 事件订阅：添加 `im.message.receive_v1`。
4. 将机器人添加到会话后开始对话。

## 5. MCP 接入说明

机器人在运行时会拉起 MCP 客户端（Windows 下自动使用 `cmd /c npx`）：

```bash
npx -y @larksuiteoapi/lark-mcp mcp -a <APP_ID> -s <APP_SECRET> -d <LARK_DOMAIN>
```

若用户完成 OAuth 授权，服务会改为携带用户 token 创建 MCP client（`--token-mode user_access_token`），用于访问用户态资源。

## 6. 已做的定制改动

1. 默认模型改为 `gpt-5-codex`。
2. 增加 `im.message.receive_v1` 事件去重（防止飞书重试触发重复回复）。
3. 保留官方示例结构，便于后续继续按官方文档升级。

## 7. 本机控制命令（已接入）

机器人已支持在飞书中触发当前电脑命令执行：

- `/exec <cmd>`：通过 `cmd.exe` 执行命令
- `/ps <script>`：通过 `powershell` 执行脚本
- `/exec-help`：查看命令帮助

对应 `.env` 开关：

```env
LOCAL_EXEC_ENABLED=true
LOCAL_EXEC_TIMEOUT_MS=120000
LOCAL_EXEC_MAX_OUTPUT_CHARS=1500
```

## 8. Codex Bridge（已接入）

机器人已支持桥接版 Codex 对话（可读取 `CODEX_HOME/skills` 作为技能上下文）：

- `/codex <问题>`：调用桥接版 Codex
- `/codex-model`：查看当前模型与推理等级
- `/codex-model list`：查看可选模型与推理等级
- `/codex-model <model>`：切换模型
- `/codex-model reasoning <effort>`：切换推理等级
- `/codex-model <model> <effort>`：同时切换模型与推理等级
- `/codex-dir <路径>`：切换当前会话工作目录
- `/codex-dir`：查看当前工作目录
- `/codex-dir list`：查看候选目录
- `/codex-dir -list`：查看候选目录（别名）
- `/codex-dir-reset`：恢复默认工作目录
- `/codex-help`：查看桥接命令
- `/codex-skills`：列出可用 skills
- `/codex-reset`：重置桥接会话上下文

## 9. 用户授权策略（已调整）

当前逻辑已改为：

- 普通对话默认不强制登录，优先使用 `tenant_access_token`
- 只有明显需要用户资源时，再提示升级到 `user_access_token`
- 支持本地保存登录态与后续刷新

可用命令：

- `/login`：发起用户授权登录
- `/logout`：清除本地登录态
- `/auth-status`：查看当前授权状态

本地登录态文件：

```env
LARK_AUTH_STATE_FILE=../output/lark-auth-store.json
```

说明：

- OAuth scope 已加入 `offline_access`
- 获得 `refresh_token` 后，服务会在 access token 到期时自动刷新
- 只有 `refresh_token` 失效、过期或被撤销时，才需要重新登录

每次对话最终回包会追加上下文尾注：

```text
[context used xxk  max xxk  model xxx  reasoning yyy]
```

建议配置：

```env
CODEX_BRIDGE_ENABLED=true
CODEX_BRIDGE_AUTO_EXEC=true
CODEX_HOME=C:/Users/Tree/.codex
CODEX_WORKDIR=E:/CodeXCommunity
CODEX_WORKDIR_ROOTS=E:/CodeXCommunity;E:/PhpWorkSpace
CODEX_BRIDGE_BASE_URL=https://api.openai.com/v1
CODEX_BRIDGE_MODEL=gpt-5-codex
CODEX_BRIDGE_REASONING_EFFORT=high
CODEX_BRIDGE_AVAILABLE_MODELS=gpt-5.3-codex;gpt-5-codex;gpt-5.4;gpt-5.2
CODEX_BRIDGE_AVAILABLE_REASONING=minimal;low;medium;high;xhigh
CODEX_BRIDGE_TIMEOUT_MS=240000
CODEX_BRIDGE_MAX_SKILLS=4
CODEX_BRIDGE_MAX_SKILL_CHARS=6000
CODEX_BRIDGE_MAX_OUTPUT_CHARS=1500
CODEX_BRIDGE_MAX_CONTEXT_TOKENS=1000000
CODEX_BRIDGE_OWNER_OPEN_ID=
```

说明：
- `CODEX_BRIDGE_OWNER_OPEN_ID` 留空表示不限制调用人；建议上线时填入你的 `open_id`。
- `CODEX_BRIDGE_BASE_URL`、`CODEX_BRIDGE_MODEL` 可直接复用你 Codex 代理配置。
- `CODEX_BRIDGE_AUTO_EXEC=true` 时，`/codex` 在模型返回 `EXECUTE_*` 指令时会自动执行本机命令。
