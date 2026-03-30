#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PROJECT_ROOT="$REPO_ROOT/workspace/feishu_mcp_bot"
PORT=3000
TARGET_HOST="127.0.0.1"
RUN_MCP_HELP_CHECK=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --project-root) PROJECT_ROOT="$2"; shift 2 ;;
    --port) PORT="$2"; shift 2 ;;
    --target-host) TARGET_HOST="$2"; shift 2 ;;
    --run-mcp-help-check) RUN_MCP_HELP_CHECK=1; shift ;;
    *) echo "Unknown argument: $1" >&2; exit 1 ;;
  esac
done

read_dotenv_value() {
  local key="$1"
  [[ -f "$PROJECT_ROOT/.env" ]] || return 0
  node - "$PROJECT_ROOT/.env" "$key" <<'NODE'
const fs = require('fs');
const [, , envPath, key] = process.argv;
const raw = fs.readFileSync(envPath, 'utf8');
for (const line of raw.split(/\r?\n/)) {
  const t = line.trim();
  if (!t || t.startsWith('#')) continue;
  const idx = t.indexOf('=');
  if (idx < 1) continue;
  const k = t.slice(0, idx).trim();
  const v = t.slice(idx + 1).trim();
  if (k === key) {
    process.stdout.write(v);
    break;
  }
}
NODE
}

resolve_path() {
  local value="$1"
  if [[ -z "$value" ]]; then
    return 0
  fi
  node - "$PROJECT_ROOT" "$value" <<'NODE'
const path = require('path');
const [, , base, value] = process.argv;
process.stdout.write(path.isAbsolute(value) ? value : path.resolve(base, value));
NODE
}

get_bot_pids() {
  ps -axo pid=,command= | grep -v grep | while read -r pid cmd; do
    if [[ "$cmd" == *"$PROJECT_ROOT"* ]] && [[ "$cmd" =~ ts-node\ src/app\.ts|npm(\.cmd)?\ run\ dev|feishu_mcp_bot ]]; then
      echo "$pid"
    fi
  done
}

write_status() {
  printf "%-22s %-8s %s\n" "$1" "$2" "$3"
}

echo "==== Feishu Bot Monitor ===="
echo "ProjectRoot: $PROJECT_ROOT"
echo "Time: $(date '+%Y-%m-%d %H:%M:%S')"
echo

mapfile -t pids < <(get_bot_pids || true)
if [[ ${#pids[@]} -gt 0 ]]; then
  write_status "BotProcess" "OK" "count=${#pids[@]}"
  echo "  PID: $(IFS=,; echo "${pids[*]}")"
else
  write_status "BotProcess" "FAIL" "count=0"
fi

if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  write_status "PortListening" "OK" "port=$PORT"
  echo "  $(lsof -nP -iTCP:"$PORT" -sTCP:LISTEN | tail -n +2 | head -n 1)"
  port_ok=1
else
  write_status "PortListening" "FAIL" "port=$PORT"
  port_ok=0
fi

http_code="$(curl -s -o /dev/null -m 5 -w '%{http_code}' "http://$TARGET_HOST:$PORT/" || true)"
if [[ "$http_code" =~ ^[0-9]+$ ]] && [[ "$http_code" -ge 200 ]] && [[ "$http_code" -lt 500 ]]; then
  write_status "HttpCheck" "OK" "status=$http_code"
  http_ok=1
else
  write_status "HttpCheck" "FAIL" "curl_failed"
  http_ok=0
fi

if [[ -f "$PROJECT_ROOT/.env" ]]; then
  write_status ".envFile" "OK" "$PROJECT_ROOT/.env"
else
  write_status ".envFile" "FAIL" "$PROJECT_ROOT/.env"
fi

for key in APP_ID APP_SECRET LARK_DOMAIN OPENAI_MODEL OPENAI_BASE_URL LARK_MCP_NODE_PATH LARK_MCP_LOCAL_CLI; do
  value="$(read_dotenv_value "$key")"
  if [[ -n "$value" ]]; then
    write_status "env:$key" "OK" "set"
  else
    write_status "env:$key" "FAIL" "missing"
  fi
done

auth_store="$(resolve_path "$(read_dotenv_value LARK_AUTH_STATE_FILE)")"
if [[ -n "$auth_store" ]]; then
  if [[ -e "$auth_store" ]]; then
    write_status "auth-store-file" "OK" "$auth_store"
  else
    write_status "auth-store-file" "INFO" "$auth_store"
  fi
fi

node_path="$(read_dotenv_value LARK_MCP_NODE_PATH)"
if [[ -z "$node_path" ]]; then node_path="node"; fi
cli_path="$(resolve_path "$(read_dotenv_value LARK_MCP_LOCAL_CLI)")"

if command -v "$node_path" >/dev/null 2>&1 || [[ -x "$node_path" ]]; then
  write_status "McpNodePath" "OK" "$node_path"
  node_ok=1
else
  write_status "McpNodePath" "FAIL" "$node_path"
  node_ok=0
fi

if [[ -n "$cli_path" && -f "$cli_path" ]]; then
  write_status "McpCliPath" "OK" "$cli_path"
  cli_ok=1
else
  write_status "McpCliPath" "FAIL" "$cli_path"
  cli_ok=0
fi

if [[ $RUN_MCP_HELP_CHECK -eq 1 && $node_ok -eq 1 && $cli_ok -eq 1 ]]; then
  if "$node_path" "$cli_path" mcp --help >/tmp/feishu_mcp_help.$$ 2>&1; then
    write_status "McpHelpCheck" "OK" "exit=0"
    head -n 1 /tmp/feishu_mcp_help.$$ | sed 's/^/  /'
  else
    write_status "McpHelpCheck" "FAIL" "exit=$?"
  fi
  rm -f /tmp/feishu_mcp_help.$$ >/dev/null 2>&1 || true
fi

echo
if [[ ${#pids[@]} -gt 0 && $port_ok -eq 1 && $http_ok -eq 1 && $node_ok -eq 1 && $cli_ok -eq 1 ]]; then
  echo "Summary: READY (can chat in Feishu after platform-side bot permissions/subscriptions are configured)."
  exit 0
fi

echo "Summary: NOT READY (see FAIL/missing items above)."
exit 1

