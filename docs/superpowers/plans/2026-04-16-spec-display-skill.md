# Spec Display Skill Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a Claude Code skill that opens markdown files in a browser with live reload for comfortable spec/plan review.

**Architecture:** A zero-dependency Node.js server (stdlib only) serves an HTML shell that renders markdown client-side via CDN-loaded `marked` and `highlight.js`. File changes trigger WebSocket notifications for instant content refresh. Bash scripts handle server lifecycle.

**Tech Stack:** Node.js (stdlib: http, fs, path, crypto), marked (CDN), highlight.js (CDN), Bash

**Spec:** `docs/superpowers/specs/2026-04-16-spec-display-skill-design.md`

---

## File Structure

```
spec-display/
  SKILL.md                    # Skill definition — when/how Claude invokes
  scripts/
    server.cjs                # Node.js server: HTTP + WebSocket + file watcher
    start-server.sh           # Launcher: validates args, backgrounds server, relays JSON
    stop-server.sh            # Stopper: reads PID file, kills process, cleans up
```

The skill will be installed at `~/.claude/skills/spec-display/`.

---

### Task 1: WebSocket Protocol Utilities

The server needs a minimal RFC 6455 WebSocket implementation (no npm deps). This is a pure-function module that can be tested independently.

**Files:**
- Create: `spec-display/scripts/server.cjs` (WebSocket section only — we'll add HTTP and file watching in later tasks)
- Test: `spec-display/scripts/test-websocket.cjs`

- [ ] **Step 1: Write the failing test for WebSocket frame encoding/decoding**

```javascript
const assert = require('assert');
const { computeAcceptKey, encodeFrame, decodeFrame, OPCODES } = require('./server.cjs');

// Test accept key computation (known test vector from RFC 6455 Section 4.2.2)
const testKey = 'dGhlIHNhbXBsZSBub25jZQ==';
const expected = 's3pPLMBiTxaQ9kYGzzhZRbK+xOo=';
assert.strictEqual(computeAcceptKey(testKey), expected, 'Accept key must match RFC 6455 test vector');

// Test frame round-trip: encode a text frame, then decode with mask applied
const payload = Buffer.from('hello');
const encoded = encodeFrame(OPCODES.TEXT, payload);
assert.strictEqual(encoded[0] & 0x0F, OPCODES.TEXT, 'Opcode should be TEXT');
assert.strictEqual(encoded[1], 5, 'Payload length should be 5');

// Test decoding a masked client frame
const mask = Buffer.from([0x12, 0x34, 0x56, 0x78]);
const maskedPayload = Buffer.alloc(payload.length);
for (let i = 0; i < payload.length; i++) {
  maskedPayload[i] = payload[i] ^ mask[i % 4];
}
const clientFrame = Buffer.alloc(2 + 4 + payload.length);
clientFrame[0] = 0x81; // FIN + TEXT
clientFrame[1] = 0x80 | payload.length; // MASK bit + length
mask.copy(clientFrame, 2);
maskedPayload.copy(clientFrame, 6);

const decoded = decodeFrame(clientFrame);
assert.strictEqual(decoded.opcode, OPCODES.TEXT);
assert.strictEqual(decoded.payload.toString(), 'hello');
assert.strictEqual(decoded.bytesConsumed, clientFrame.length);

console.log('All WebSocket tests passed');
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node spec-display/scripts/test-websocket.cjs`
Expected: FAIL — `Cannot find module './server.cjs'` or missing exports

- [ ] **Step 3: Implement the WebSocket protocol utilities**

In `server.cjs`, implement and export: `OPCODES`, `computeAcceptKey`, `encodeFrame`, `decodeFrame`. Follow the same pattern as the brainstorming skill's `server.cjs` lines 1–72.

```javascript
const crypto = require('crypto');
const http = require('http');
const fs = require('fs');
const path = require('path');

const OPCODES = { TEXT: 0x01, CLOSE: 0x08, PING: 0x09, PONG: 0x0A };
const WS_MAGIC = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function computeAcceptKey(clientKey) {
  return crypto.createHash('sha1').update(clientKey + WS_MAGIC).digest('base64');
}

function encodeFrame(opcode, payload) {
  const fin = 0x80;
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = fin | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = fin | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = fin | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

function decodeFrame(buffer) {
  if (buffer.length < 2) return null;
  const opcode = buffer[0] & 0x0F;
  const masked = (buffer[1] & 0x80) !== 0;
  let payloadLen = buffer[1] & 0x7F;
  let offset = 2;
  if (!masked) throw new Error('Client frames must be masked');
  if (payloadLen === 126) {
    if (buffer.length < 4) return null;
    payloadLen = buffer.readUInt16BE(2);
    offset = 4;
  } else if (payloadLen === 127) {
    if (buffer.length < 10) return null;
    payloadLen = Number(buffer.readBigUInt64BE(2));
    offset = 10;
  }
  const maskOffset = offset;
  const dataOffset = offset + 4;
  const totalLen = dataOffset + payloadLen;
  if (buffer.length < totalLen) return null;
  const mask = buffer.slice(maskOffset, dataOffset);
  const data = Buffer.alloc(payloadLen);
  for (let i = 0; i < payloadLen; i++) {
    data[i] = buffer[dataOffset + i] ^ mask[i % 4];
  }
  return { opcode, payload: data, bytesConsumed: totalLen };
}

module.exports = { computeAcceptKey, encodeFrame, decodeFrame, OPCODES };
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node spec-display/scripts/test-websocket.cjs`
Expected: `All WebSocket tests passed`

- [ ] **Step 5: Commit**

```bash
git add spec-display/scripts/server.cjs spec-display/scripts/test-websocket.cjs
git commit -m "feat: add WebSocket protocol utilities for spec-display server"
```

---

### Task 2: HTTP Server with HTML Shell and Content Endpoint

Add the HTTP server that serves the HTML template at `GET /` and raw markdown at `GET /content`.

**Files:**
- Modify: `spec-display/scripts/server.cjs`
- Test: `spec-display/scripts/test-server.cjs`

- [ ] **Step 1: Write the failing test for HTTP endpoints**

```javascript
const http = require('http');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const os = require('os');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-display-test-'));
const testFile = path.join(testDir, 'test.md');
fs.writeFileSync(testFile, '# Hello World\n\nThis is a test.');

process.env.SPEC_DISPLAY_FILE = testFile;
process.env.SPEC_DISPLAY_HOST = '127.0.0.1';
process.env.SPEC_DISPLAY_PORT = '0';

const { startServer } = require('./server.cjs');

function fetch(urlPath) {
  return new Promise((resolve, reject) => {
    http.get(`http://127.0.0.1:${server.address().port}${urlPath}`, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => resolve({ status: res.statusCode, body: data, headers: res.headers }));
    }).on('error', reject);
  });
}

let server;

async function runTests() {
  server = await startServer();
  try {
    // GET / should return HTML containing marked CDN script
    const index = await fetch('/');
    assert.strictEqual(index.status, 200);
    assert(index.headers['content-type'].includes('text/html'));
    assert(index.body.includes('marked'), 'HTML shell should load marked library');

    // GET /content should return raw markdown
    const content = await fetch('/content');
    assert.strictEqual(content.status, 200);
    assert.strictEqual(content.body, '# Hello World\n\nThis is a test.');

    // GET /unknown should return 404
    const notFound = await fetch('/unknown');
    assert.strictEqual(notFound.status, 404);

    console.log('All HTTP server tests passed');
  } finally {
    server.close();
    fs.rmSync(testDir, { recursive: true });
  }
}

runTests().catch(err => { console.error(err); process.exit(1); });
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node spec-display/scripts/test-server.cjs`
Expected: FAIL — `startServer` not exported or server doesn't serve expected content

- [ ] **Step 3: Implement the HTTP server**

Add to `server.cjs`:
- Configuration from env vars: `SPEC_DISPLAY_FILE` (path to markdown file), `SPEC_DISPLAY_HOST`, `SPEC_DISPLAY_PORT`
- `GET /` handler: returns the inline HTML template string containing:
  - CDN links for `marked` and `highlight.js`
  - A `<div id="content">` container
  - JS that fetches `/content`, renders with `marked.parse()`, applies syntax highlighting
  - WebSocket connection setup (reconnect on drop)
  - Connection status indicator
  - Filename display in header
  - Clean reading-focused CSS (light bg, ~800px max-width, good typography)
- `GET /content` handler: reads and returns the raw markdown file
- 404 for everything else
- `startServer()` function that returns a promise resolving to the `http.Server` once listening
- Export `startServer`

- [ ] **Step 4: Run test to verify it passes**

Run: `node spec-display/scripts/test-server.cjs`
Expected: `All HTTP server tests passed`

- [ ] **Step 5: Commit**

```bash
git add spec-display/scripts/server.cjs spec-display/scripts/test-server.cjs
git commit -m "feat: add HTTP server with HTML shell and markdown content endpoint"
```

---

### Task 3: WebSocket Upgrade and File Watching

Wire the WebSocket upgrade handler into the HTTP server and add file watching with debounced change notifications.

**Files:**
- Modify: `spec-display/scripts/server.cjs`
- Test: `spec-display/scripts/test-file-watch.cjs`

- [ ] **Step 1: Write the failing test for file watching + WebSocket notification**

```javascript
const http = require('http');
const net = require('net');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const os = require('os');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-display-test-'));
const testFile = path.join(testDir, 'test.md');
fs.writeFileSync(testFile, '# Original');

process.env.SPEC_DISPLAY_FILE = testFile;
process.env.SPEC_DISPLAY_HOST = '127.0.0.1';
process.env.SPEC_DISPLAY_PORT = '0';

const { startServer, OPCODES } = require('./server.cjs');

function connectWebSocket(port) {
  return new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString('base64');
    const socket = net.createConnection(port, '127.0.0.1', () => {
      socket.write(
        'GET / HTTP/1.1\r\n' +
        'Host: 127.0.0.1:' + port + '\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        'Sec-WebSocket-Key: ' + key + '\r\n' +
        'Sec-WebSocket-Version: 13\r\n\r\n'
      );
    });
    socket.once('data', (data) => {
      const response = data.toString();
      if (response.includes('101')) resolve(socket);
      else reject(new Error('WebSocket upgrade failed: ' + response));
    });
    socket.on('error', reject);
  });
}

async function runTests() {
  const server = await startServer();
  const port = server.address().port;
  try {
    const ws = await connectWebSocket(port);

    // Wait for update message after file change
    const updateReceived = new Promise((resolve) => {
      ws.on('data', (data) => {
        // Parse the WebSocket frame to extract the JSON payload
        const opcode = data[0] & 0x0F;
        if (opcode === OPCODES.TEXT) {
          const len = data[1] & 0x7F;
          const payload = data.slice(2, 2 + len).toString();
          const msg = JSON.parse(payload);
          if (msg.type === 'update') resolve(msg);
        }
      });
    });

    // Modify the file
    fs.writeFileSync(testFile, '# Updated');

    // Should receive update within 1 second
    const msg = await Promise.race([
      updateReceived,
      new Promise((_, reject) => setTimeout(() => reject(new Error('Timeout: no update received')), 2000))
    ]);

    assert.strictEqual(msg.type, 'update');

    ws.destroy();
    console.log('All file watch tests passed');
  } finally {
    server.close();
    fs.rmSync(testDir, { recursive: true });
  }
}

runTests().catch(err => { console.error(err); process.exit(1); });
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node spec-display/scripts/test-file-watch.cjs`
Expected: FAIL — no WebSocket upgrade handling or no file watcher broadcasting updates

- [ ] **Step 3: Implement WebSocket upgrade and file watching**

Add to `server.cjs`:
- WebSocket upgrade handler on the HTTP server (reuse `computeAcceptKey`, `encodeFrame`, `decodeFrame`)
- `clients` Set tracking connected WebSocket sockets
- `broadcast(msg)` function to send JSON to all clients
- `fs.watch()` on the target file with 200ms debounce
- On file change: broadcast `{"type": "update"}`
- Handle file deletion + recreation: if `fs.watch` fires an error or the file disappears, poll every 500ms until the file reappears, then re-establish the watcher
- Handle PING/PONG, CLOSE frames properly

- [ ] **Step 4: Run test to verify it passes**

Run: `node spec-display/scripts/test-file-watch.cjs`
Expected: `All file watch tests passed`

- [ ] **Step 5: Commit**

```bash
git add spec-display/scripts/server.cjs spec-display/scripts/test-file-watch.cjs
git commit -m "feat: add WebSocket upgrade handler and file watching with live reload"
```

---

### Task 4: Server Lifecycle (PID file, parent monitoring, idle timeout)

Add the self-cleanup mechanisms: PID file writing, parent process monitoring, and idle timeout.

**Files:**
- Modify: `spec-display/scripts/server.cjs`
- Test: `spec-display/scripts/test-lifecycle.cjs`

- [ ] **Step 1: Write the failing test for lifecycle behavior**

```javascript
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const os = require('os');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-display-test-'));
const testFile = path.join(testDir, 'test.md');
fs.writeFileSync(testFile, '# Test');

process.env.SPEC_DISPLAY_FILE = testFile;
process.env.SPEC_DISPLAY_HOST = '127.0.0.1';
process.env.SPEC_DISPLAY_PORT = '0';
process.env.SPEC_DISPLAY_OWNER_PID = '';

const { startServer } = require('./server.cjs');

async function runTests() {
  // Capture stdout to verify JSON output
  const originalWrite = process.stdout.write;
  let stdoutCapture = '';
  process.stdout.write = function(chunk) {
    stdoutCapture += chunk.toString();
    return originalWrite.apply(this, arguments);
  };

  const server = await startServer();
  const port = server.address().port;

  process.stdout.write = originalWrite;

  try {
    // PID file should exist
    const pidFile = `/tmp/spec-display-${port}.pid`;
    assert(fs.existsSync(pidFile), 'PID file should be created');
    const pid = parseInt(fs.readFileSync(pidFile, 'utf-8').trim());
    assert.strictEqual(pid, process.pid, 'PID file should contain current process PID');

    // JSON output should contain required fields
    const jsonLine = stdoutCapture.split('\n').find(l => l.includes('server-started'));
    assert(jsonLine, 'Server should output server-started JSON to stdout');
    const info = JSON.parse(jsonLine);
    assert.strictEqual(info.type, 'server-started');
    assert.strictEqual(info.port, port);
    assert.strictEqual(info.pid, process.pid);
    assert(info.url.includes(String(port)), 'URL should contain port');
    assert(info.file, 'JSON should include file path');

    assert(server.listening, 'Server should be listening');

    console.log('All lifecycle tests passed');
  } finally {
    server.close();
    // Verify PID file is cleaned up on close
    const pidFile = `/tmp/spec-display-${port}.pid`;
    // Give server.close a moment
    await new Promise(r => setTimeout(r, 100));
    assert(!fs.existsSync(pidFile), 'PID file should be removed on close');
    fs.rmSync(testDir, { recursive: true });
  }
}

runTests().catch(err => { console.error(err); process.exit(1); });
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node spec-display/scripts/test-lifecycle.cjs`
Expected: FAIL — no PID file created

- [ ] **Step 3: Implement lifecycle management**

Add to `server.cjs`:
- On server start: write PID to `/tmp/spec-display-<port>.pid`
- On server close: remove PID file
- `SPEC_DISPLAY_OWNER_PID` env var: if set, check every 60s if parent is alive (`process.kill(pid, 0)`), shut down if not
- Activity tracking: `touchActivity()` called on HTTP requests and WebSocket messages
- Idle timeout: if no activity for 30 minutes, shut down
- JSON output to stdout on start: `{"type": "server-started", "port": N, "pid": N, "url": "http://...", "file": "..."}`

- [ ] **Step 4: Run test to verify it passes**

Run: `node spec-display/scripts/test-lifecycle.cjs`
Expected: `All lifecycle tests passed`

- [ ] **Step 5: Commit**

```bash
git add spec-display/scripts/server.cjs spec-display/scripts/test-lifecycle.cjs
git commit -m "feat: add PID file, parent monitoring, and idle timeout"
```

---

### Task 5: Start Server Script

**Files:**
- Create: `spec-display/scripts/start-server.sh`
- Test: `spec-display/scripts/test-start-server.sh`

- [ ] **Step 1: Write the failing test**

```bash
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
output=$("$SCRIPT_DIR/start-server.sh" "$TMPDIR/test.md")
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bash spec-display/scripts/test-start-server.sh`
Expected: FAIL — `start-server.sh` not found

- [ ] **Step 3: Implement start-server.sh**

```bash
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

nohup env SPEC_DISPLAY_FILE="$FILE_PATH" SPEC_DISPLAY_HOST="127.0.0.1" SPEC_DISPLAY_PORT="0" SPEC_DISPLAY_OWNER_PID="$OWNER_PID" node "$SCRIPT_DIR/server.cjs" > "$LOG_FILE" 2>&1 &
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
```

Make executable: `chmod +x spec-display/scripts/start-server.sh`

- [ ] **Step 4: Run test to verify it passes**

Run: `bash spec-display/scripts/test-start-server.sh`
Expected: `All start-server tests passed`

- [ ] **Step 5: Commit**

```bash
git add spec-display/scripts/start-server.sh spec-display/scripts/test-start-server.sh
git commit -m "feat: add start-server.sh launcher script"
```

---

### Task 6: Stop Server Script

**Files:**
- Create: `spec-display/scripts/stop-server.sh`
- Test: tested as part of `test-start-server.sh` (already used there); add explicit test

- [ ] **Step 1: Write the failing test**

```bash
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
start_output=$("$SCRIPT_DIR/start-server.sh" "$TMPDIR/test.md")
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bash spec-display/scripts/test-stop-server.sh`
Expected: FAIL — `stop-server.sh` not found

- [ ] **Step 3: Implement stop-server.sh**

```bash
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
```

Make executable: `chmod +x spec-display/scripts/stop-server.sh`

- [ ] **Step 4: Run test to verify it passes**

Run: `bash spec-display/scripts/test-stop-server.sh`
Expected: `All stop-server tests passed`

- [ ] **Step 5: Commit**

```bash
git add spec-display/scripts/stop-server.sh spec-display/scripts/test-stop-server.sh
git commit -m "feat: add stop-server.sh cleanup script"
```

---

### Task 7: Browser Opening with Platform Detection

The server should open the browser automatically on start. This needs to detect macOS vs Linux.

**Files:**
- Modify: `spec-display/scripts/server.cjs` — add browser opening after server starts listening

- [ ] **Step 1: Write the failing test**

```javascript
const assert = require('assert');
const { getOpenCommand } = require('./server.cjs');

// On macOS, should return 'open'. On Linux, should return 'xdg-open'.
const cmd = getOpenCommand();
const platform = process.platform;
if (platform === 'darwin') {
  assert.strictEqual(cmd, 'open', 'macOS should use open');
} else if (platform === 'linux') {
  assert.strictEqual(cmd, 'xdg-open', 'Linux should use xdg-open');
} else {
  console.log('SKIP: platform detection test only runs on macOS/Linux');
}

console.log('All browser open tests passed');
```

Save as `spec-display/scripts/test-browser-open.cjs`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node spec-display/scripts/test-browser-open.cjs`
Expected: FAIL — `getOpenCommand` not exported

- [ ] **Step 3: Implement platform-aware browser opening**

Add to `server.cjs`:

```javascript
function getOpenCommand() {
  return process.platform === 'darwin' ? 'open' : 'xdg-open';
}
```

In `startServer()`, after `server.listen` callback fires, call:

```javascript
const { execFile } = require('child_process');
execFile(getOpenCommand(), [url], (err) => {
  if (err) console.error('Failed to open browser:', err.message);
});
```

Export `getOpenCommand`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node spec-display/scripts/test-browser-open.cjs`
Expected: `All browser open tests passed`

- [ ] **Step 5: Commit**

```bash
git add spec-display/scripts/server.cjs spec-display/scripts/test-browser-open.cjs
git commit -m "feat: add platform-aware browser opening (macOS + Linux)"
```

---

### Task 8: SKILL.md

Write the skill definition file.

**Files:**
- Create: `spec-display/SKILL.md`

- [ ] **Step 1: Write SKILL.md**

```markdown
---
name: spec-display
description: Use when the user asks to view, preview, or review a markdown spec, plan, or design document in the browser
---

# Spec Display

Opens a markdown file in the browser with live reload. For reviewing specs, plans, and design documents during Claude Code sessions.

## Usage

**To open a file:**

1. Resolve the file path to an absolute path
2. Verify the file exists
3. Run: `<skill-scripts-dir>/start-server.sh <absolute-path-to-file>`
4. Report the URL from the JSON output to the user

**To stop the server:**

1. Run: `<skill-scripts-dir>/stop-server.sh <port>`
2. Confirm to the user

Replace `<skill-scripts-dir>` with the absolute path to this skill's `scripts/` directory.

## Trigger Phrases

"show me the spec", "open the plan in the browser", "let me review that", "preview this doc"
```

- [ ] **Step 2: Verify skill frontmatter is valid**

Check: `name` uses only letters/numbers/hyphens, `description` starts with "Use when", total frontmatter under 1024 chars.

- [ ] **Step 3: Commit**

```bash
git add spec-display/SKILL.md
git commit -m "feat: add SKILL.md skill definition"
```

---

### Task 9: Install Skill and End-to-End Test

Install the skill to `~/.claude/skills/` and run a manual end-to-end test.

**Files:**
- No new files — this is an integration/installation step

- [ ] **Step 1: Create symlink or copy to skills directory**

```bash
mkdir -p ~/.claude/skills
ln -sf "$(pwd)/spec-display" ~/.claude/skills/spec-display
```

- [ ] **Step 2: End-to-end test**

Run: `spec-display/scripts/start-server.sh docs/superpowers/specs/2026-04-16-spec-display-skill-design.md`

Verify:
- JSON output with `server-started` type
- Browser opens with the rendered spec
- Markdown renders with proper headings, code blocks, lists
- Syntax highlighting works on code blocks
- Filename shown in header
- Connection status indicator shows "connected"

- [ ] **Step 3: Test live reload**

While the browser is open, edit the spec file (add a line). Verify the browser updates within ~1 second without a full page reload.

- [ ] **Step 4: Test stop**

Run: `spec-display/scripts/stop-server.sh <port>`

Verify:
- JSON output with `stopped` status
- PID file removed
- Browser shows disconnected status (reconnecting indicator)

- [ ] **Step 5: Commit installation setup**

No new files to commit — this task is verification only. If any fixes were needed during E2E testing, commit them with specific `git add <files>` commands.
