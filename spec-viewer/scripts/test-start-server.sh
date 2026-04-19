#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

# Create a temp markdown file
TMPDIR=$(mktemp -d)
echo "# Test" > "$TMPDIR/test.md"

# Test: missing argument should fail
output=$("$SCRIPT_DIR/start-server.sh" 2>&1 || true)
if echo "$output" | grep -q '"error"'; then
  echo "PASS: missing argument produces error"
else
  echo "FAIL: missing argument should produce error JSON"
  exit 1
fi

# Test: nonexistent file should fail
output=$("$SCRIPT_DIR/start-server.sh" "/nonexistent/file.md" 2>&1 || true)
if echo "$output" | grep -q '"error"'; then
  echo "PASS: nonexistent file produces error"
else
  echo "FAIL: nonexistent file should produce error JSON"
  exit 1
fi

# Test: valid file should start server and output JSON
output=$(SPEC_DISPLAY_NO_OPEN=1 "$SCRIPT_DIR/start-server.sh" "$TMPDIR/test.md")
if echo "$output" | grep -q '"server-started"'; then
  echo "PASS: server started successfully"
  pid=$(echo "$output" | grep -o '"pid":[0-9]*' | grep -o '[0-9]*')
  kill "$pid" 2>/dev/null || true
else
  echo "FAIL: server should output server-started JSON"
  exit 1
fi

rm -rf "$TMPDIR"
echo "All start-server tests passed"
