#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PAIRINGS_PATH="$REPO_ROOT/workspace/feishu_mcp_bot/output/lark-pairings.json"
MAPPINGS_PATH="$REPO_ROOT/workspace/feishu_mcp_bot/output/lark-chat-mapping.json"
CODE=""
REMARK=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --code) CODE="$2"; shift 2 ;;
    --remark) REMARK="$2"; shift 2 ;;
    --pairings-path) PAIRINGS_PATH="$2"; shift 2 ;;
    --mappings-path) MAPPINGS_PATH="$2"; shift 2 ;;
    *) echo "Unknown argument: $1" >&2; exit 1 ;;
  esac
done

if [[ -z "$CODE" ]]; then
  echo "Missing required --code" >&2
  exit 1
fi

node - "$CODE" "$REMARK" "$PAIRINGS_PATH" "$MAPPINGS_PATH" <<'NODE'
const fs = require('fs');
const path = require('path');

const [, , rawCode, remark, pairingsPath, mappingsPath] = process.argv;
const code = rawCode.trim().toUpperCase();

function readJson(filePath, fallback) {
  if (!fs.existsSync(filePath)) return fallback;
  const raw = fs.readFileSync(filePath, 'utf8').trim();
  if (!raw) return fallback;
  return JSON.parse(raw);
}

function writeJson(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

const pairings = readJson(pairingsPath, { pairings: {} });
const mappings = readJson(mappingsPath, { users: {} });
const pairing = pairings.pairings[code];
if (!pairing) throw new Error(`Pairing code not found: ${code}`);

const now = Date.now();
if (pairing.status === 'pending' && Number(pairing.expiresAt) <= now) {
  throw new Error(`Pairing code expired: ${code}`);
}

const approvedAt = pairing.approvedAt || now;
const effectiveRemark = (remark || pairing.remark || '').trim();

pairings.pairings[code] = {
  provider: 'feishu',
  code,
  openId: pairing.openId,
  chatId: pairing.chatId,
  status: 'approved',
  createdAt: Number(pairing.createdAt),
  approvedAt,
  expiresAt: Number(pairing.expiresAt),
  ...(effectiveRemark ? { remark: effectiveRemark } : {}),
};

const currentUser = mappings.users[pairing.openId] || {};
mappings.users[pairing.openId] = {
  openId: pairing.openId,
  provider: 'feishu',
  chatId: pairing.chatId,
  lastSeenAt: currentUser.lastSeenAt || now,
  approvedAt,
  ...(currentUser.name ? { name: currentUser.name } : {}),
  ...(effectiveRemark ? { remark: effectiveRemark } : {}),
};

writeJson(pairingsPath, pairings);
writeJson(mappingsPath, mappings);

console.log(JSON.stringify({
  ok: true,
  code,
  status: 'approved',
  openId: pairing.openId,
  chatId: pairing.chatId,
  remark: effectiveRemark,
  approvedAt,
  pairingsPath,
  mappingsPath,
}, null, 2));
NODE

