#!/usr/bin/env bash
#
# Run every test under spec-viewer/scripts/. Prints a per-test status line
# and a summary at the end. Exits 0 if all pass, 1 if any failed.
#
# Tests that spawn the server use SPEC_DISPLAY_NO_OPEN=1 internally so they
# don't open browser tabs.

set -u
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

NODE_TESTS=(
  test-slug
  test-websocket
  test-server
  test-toc-shell
  test-file-watch
  test-lifecycle
  test-browser-open
  test-content-write
  test-self-write-suppression
  test-lex-roundtrip
)

SHELL_TESTS=(
  test-start-server
  test-stop-server
)

passed=()
failed=()

run_test() {
  local name="$1"
  local cmd="$2"
  printf '%-30s ' "$name"
  if output=$(eval "$cmd" 2>&1); then
    echo "PASS"
    passed+=("$name")
  else
    echo "FAIL"
    failed+=("$name")
    echo "$output" | sed 's/^/  /'
  fi
}

for t in "${NODE_TESTS[@]}"; do
  if [[ -f "$SCRIPT_DIR/$t.cjs" ]]; then
    run_test "$t" "node \"$SCRIPT_DIR/$t.cjs\""
  fi
done

for t in "${SHELL_TESTS[@]}"; do
  if [[ -f "$SCRIPT_DIR/$t.sh" ]]; then
    run_test "$t" "bash \"$SCRIPT_DIR/$t.sh\""
  fi
done

echo
echo "${#passed[@]} passed, ${#failed[@]} failed"

if [[ ${#failed[@]} -eq 0 ]]; then
  exit 0
else
  echo "Failed tests:"
  for t in "${failed[@]}"; do
    echo "  - $t"
  done
  exit 1
fi
