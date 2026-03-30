#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PROJECT_ROOT="$REPO_ROOT/workspace/feishu_mcp_bot"
PORT=3000
STARTUP_TIMEOUT_SEC=25
RESTART=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --project-root) PROJECT_ROOT="$2"; shift 2 ;;
    --port) PORT="$2"; shift 2 ;;
    --startup-timeout-sec) STARTUP_TIMEOUT_SEC="$2"; shift 2 ;;
    --restart) RESTART=1; shift ;;
    *) echo "Unknown argument: $1" >&2; exit 1 ;;
  esac
done

get_bot_pids() {
  ps -axo pid=,command= | grep -v grep | while read -r pid cmd; do
    if [[ "$cmd" == *"$PROJECT_ROOT"* ]] && [[ "$cmd" =~ ts-node\ src/app\.ts|npm(\.cmd)?\ run\ dev|feishu_mcp_bot ]]; then
      echo "$pid"
    fi
  done
}

port_listening() {
  lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1
}

if [[ ! -f "$PROJECT_ROOT/package.json" ]]; then
  echo "package.json not found under: $PROJECT_ROOT" >&2
  exit 1
fi

echo "==== Feishu Bot Starter ===="
echo "ProjectRoot: $PROJECT_ROOT"
echo "Time: $(date '+%Y-%m-%d %H:%M:%S')"
echo

mapfile -t existing < <(get_bot_pids || true)
if [[ $RESTART -eq 1 && ${#existing[@]} -gt 0 ]]; then
  echo "Restart requested. Stopping existing processes..."
  for pid in "${existing[@]}"; do
    kill -9 "$pid" 2>/dev/null || true
  done
  sleep 1
  mapfile -t existing < <(get_bot_pids || true)
fi

if [[ ${#existing[@]} -gt 0 ]]; then
  echo "Bot is already running. PID: $(IFS=,; echo "${existing[*]}")"
else
  mkdir -p "$PROJECT_ROOT/logs"
  (
    cd "$PROJECT_ROOT"
    nohup npm run dev >>"$PROJECT_ROOT/logs/bot.out.log" 2>>"$PROJECT_ROOT/logs/bot.err.log" &
    echo "Started bot process. PID: $!"
  )
fi

ready=0
for ((i=0; i<STARTUP_TIMEOUT_SEC; i++)); do
  if port_listening; then
    ready=1
    break
  fi
  sleep 1
done

if [[ $ready -eq 1 ]]; then
  echo "Port $PORT is listening."
  bash "$REPO_ROOT/scripts/monitor-feishu-bot.sh" --project-root "$PROJECT_ROOT" --port "$PORT" --run-mcp-help-check
else
  echo "Port $PORT did not become ready within ${STARTUP_TIMEOUT_SEC}s."
  exit 1
fi

