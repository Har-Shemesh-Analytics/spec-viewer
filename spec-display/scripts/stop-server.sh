#!/usr/bin/env bash

PORT="$1"
if [[ -z "${PORT:-}" ]]; then
  echo '{"error": "Usage: stop-server.sh <port>"}'
  exit 1
fi

PID_FILE="/tmp/spec-display-${PORT}.pid"

if [[ -f "$PID_FILE" ]]; then
  pid=$(cat "$PID_FILE")

  kill "$pid" 2>/dev/null || true

  # Wait for graceful shutdown (up to ~2s)
  for i in $(seq 1 20); do
    if ! kill -0 "$pid" 2>/dev/null; then
      break
    fi
    sleep 0.1
  done

  # Escalate to SIGKILL if still running
  if kill -0 "$pid" 2>/dev/null; then
    kill -9 "$pid" 2>/dev/null || true
    sleep 0.1
  fi

  if kill -0 "$pid" 2>/dev/null; then
    echo '{"status": "failed", "error": "process still running"}'
    exit 1
  fi

  rm -f "$PID_FILE"
  echo '{"status": "stopped"}'
else
  echo '{"status": "not_running"}'
fi
