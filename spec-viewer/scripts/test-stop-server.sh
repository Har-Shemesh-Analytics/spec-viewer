#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

# Test: missing argument should fail
output=$("$SCRIPT_DIR/stop-server.sh" 2>&1 || true)
if echo "$output" | grep -q '"error"'; then
  echo "PASS: missing argument produces error"
else
  echo "FAIL: missing argument should produce error JSON"
  exit 1
fi

# Test: nonexistent port should report not_running
output=$("$SCRIPT_DIR/stop-server.sh" "99999" 2>&1)
if echo "$output" | grep -q '"not_running"'; then
  echo "PASS: nonexistent port reports not_running"
else
  echo "FAIL: nonexistent port should report not_running"
  exit 1
fi

# Test: start then stop
TMPDIR=$(mktemp -d)
echo "# Test" > "$TMPDIR/test.md"
start_output=$(SPEC_DISPLAY_NO_OPEN=1 "$SCRIPT_DIR/start-server.sh" "$TMPDIR/test.md")
port=$(echo "$start_output" | grep -o '"port":[0-9]*' | grep -o '[0-9]*')

output=$("$SCRIPT_DIR/stop-server.sh" "$port")
if echo "$output" | grep -q '"stopped"'; then
  echo "PASS: server stopped successfully"
else
  echo "FAIL: stop should report stopped"
  exit 1
fi

# PID file should be cleaned up
if [[ ! -f "/tmp/spec-display-${port}.pid" ]]; then
  echo "PASS: PID file cleaned up"
else
  echo "FAIL: PID file should be removed"
  exit 1
fi

rm -rf "$TMPDIR"
echo "All stop-server tests passed"
