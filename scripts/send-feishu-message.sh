#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_PATH="$REPO_ROOT/workspace/feishu_mcp_bot/.env"
MAPPINGS_PATH="$REPO_ROOT/workspace/feishu_mcp_bot/output/lark-chat-mapping.json"
TARGET=""
TEXT=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --target) TARGET="$2"; shift 2 ;;
    --text) TEXT="$2"; shift 2 ;;
    --env-path) ENV_PATH="$2"; shift 2 ;;
    --mappings-path) MAPPINGS_PATH="$2"; shift 2 ;;
    *) echo "Unknown argument: $1" >&2; exit 1 ;;
  esac
done

if [[ -z "$TARGET" || -z "$TEXT" ]]; then
  echo "Missing required --target or --text" >&2
  exit 1
fi

node - "$TARGET" "$TEXT" "$ENV_PATH" "$MAPPINGS_PATH" <<'NODE'
const fs = require('fs');
const path = require('path');

const [, , target, text, envPath, mappingsPath] = process.argv;

function readEnv(filePath) {
  const result = {};
  const raw = fs.readFileSync(filePath, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const idx = t.indexOf('=');
    if (idx < 1) continue;
    result[t.slice(0, idx).trim()] = t.slice(idx + 1).trim();
  }
  return result;
}

function readJson(filePath, fallback) {
  if (!fs.existsSync(filePath)) return fallback;
  const raw = fs.readFileSync(filePath, 'utf8').trim();
  if (!raw) return fallback;
  return JSON.parse(raw);
}

const env = readEnv(envPath);
const mappings = readJson(mappingsPath, { users: {} });
const users = Object.values(mappings.users || {});
const matches = users.filter(user => user.chatId && (user.remark === target || user.openId === target || user.chatId === target));
if (matches.length === 0) throw new Error(`Target not found: ${target}`);
if (matches.length > 1) throw new Error(`Target is ambiguous: ${target}`);

const recipient = matches[0];
const baseUrl = String(env.LARK_DOMAIN || 'https://open.feishu.cn').replace(/\/$/, '');

async function main() {
  const tokenResp = await fetch(`${baseUrl}/open-apis/auth/v3/tenant_access_token/internal`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({
      app_id: env.APP_ID,
      app_secret: env.APP_SECRET,
    }),
  }).then(r => r.json());

  if (tokenResp.code !== 0 || !tokenResp.tenant_access_token) {
    throw new Error(`Failed to get tenant access token: ${JSON.stringify(tokenResp)}`);
  }

  const messageResp = await fetch(`${baseUrl}/open-apis/im/v1/messages?receive_id_type=chat_id`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      Authorization: `Bearer ${tokenResp.tenant_access_token}`,
    },
    body: JSON.stringify({
      receive_id: recipient.chatId,
      msg_type: 'text',
      content: JSON.stringify({ text }),
    }),
  }).then(r => r.json());

  if (messageResp.code !== 0) {
    throw new Error(`Failed to send message: ${JSON.stringify(messageResp)}`);
  }

  console.log(JSON.stringify({
    ok: true,
    target,
    openId: recipient.openId,
    chatId: recipient.chatId,
    remark: recipient.remark || '',
    messageId: messageResp.data.message_id,
    createTime: messageResp.data.create_time,
  }, null, 2));
}

main().catch(err => {
  console.error(err.stack || err.message || String(err));
  process.exit(1);
});
NODE

