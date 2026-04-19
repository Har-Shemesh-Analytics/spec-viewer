#!/usr/bin/env bash
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

FILE_PATH="$1"
if [[ -z "${FILE_PATH:-}" ]]; then
  echo '{"error": "Usage: start-server.sh <markdown-file-path>"}'
  exit 1
fi

# Resolve to absolute path
if [[ ! "$FILE_PATH" = /* ]]; then
  FILE_PATH="$(cd "$(dirname "$FILE_PATH")" && pwd)/$(basename "$FILE_PATH")"
fi

if [[ ! -f "$FILE_PATH" ]]; then
  echo "{\"error\": \"File not found: $FILE_PATH\"}"
  exit 1
fi

# Resolve the harness PID (grandparent of this script)
OWNER_PID="$(ps -o ppid= -p "$PPID" 2>/dev/null | tr -d ' ')"
if [[ -z "$OWNER_PID" || "$OWNER_PID" == "1" ]]; then
  OWNER_PID="$PPID"
fi

LOG_FILE="/tmp/spec-display-$$.log"

nohup env SPEC_DISPLAY_FILE="$FILE_PATH" SPEC_DISPLAY_HOST="127.0.0.1" SPEC_DISPLAY_PORT="0" SPEC_DISPLAY_OWNER_PID="$OWNER_PID" SPEC_DISPLAY_NO_OPEN="${SPEC_DISPLAY_NO_OPEN:-}" node "$SCRIPT_DIR/server.cjs" > "$LOG_FILE" 2>&1 &
SERVER_PID=$!
disown "$SERVER_PID" 2>/dev/null

# Wait for server-started message
for i in $(seq 1 50); do
  if grep -q "server-started" "$LOG_FILE" 2>/dev/null; then
    grep "server-started" "$LOG_FILE" | head -1
    rm -f "$LOG_FILE"
    exit 0
  fi
  sleep 0.1
done

echo '{"error": "Server failed to start within 5 seconds"}'
rm -f "$LOG_FILE"
exit 1
