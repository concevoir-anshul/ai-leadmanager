#!/bin/bash
# Starts LeadPilot if it isn't running. For hosts without a Node.js app manager
# (e.g. cPanel without "Setup Node.js App"): run it from cron every minute.
#   * * * * * /bin/bash /home/USERNAME/leadpilot/scripts/keepalive.sh
APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$APP_DIR" || exit 1

# Load Node.js installed with nvm, if present.
export NVM_DIR="$HOME/.nvm"
[ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh" >/dev/null 2>&1

PORT=$(grep -E '^PORT=' .env 2>/dev/null | tail -1 | cut -d= -f2 | tr -d '"'"'"' \r')
PORT=${PORT:-3000}

# Already running and healthy? Nothing to do.
if curl -fsS -m 5 "http://127.0.0.1:$PORT/healthz" >/dev/null 2>&1; then
  exit 0
fi

# Stop a stuck copy, then start a fresh one in the background.
if [ -f app.pid ] && kill -0 "$(cat app.pid)" 2>/dev/null; then
  kill "$(cat app.pid)" 2>/dev/null
  sleep 2
fi
echo "[$(date)] starting LeadPilot on port $PORT" >> app.log
nohup node app.cjs >> app.log 2>&1 &
echo $! > app.pid
