# Editing Support Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make every top-level markdown block click-to-edit in the spec viewer, writing changes back to the source file.

**Architecture:** Server gets one new route (`PUT /content`) that atomically rewrites the watched file plus a self-write suppression flag (`suppressWatchUntil`) so the file watcher doesn't fight our own saves. Client switches from `marked.parse(source)` (one HTML blob) to per-token rendering via `marked.lexer` + `marked.parser([token])`, with each block wrapped in a `<div class="block" data-block-index="i">` that gets a hover-revealed edit icon. Clicking the icon swaps the block for a textarea preloaded with `tokens[i].raw`; commit replaces `tokens[i].raw`, joins all `.raw` values to reconstruct the file (byte-exact, by `marked.lexer`'s contract), and PUTs it back.

**Tech Stack:** Node.js stdlib only on the server (no npm). Browser uses `marked` and `highlight.js` from CDN — same as today. Tests are standalone Node scripts under `spec-viewer/scripts/`, no test runner.

**Spec:** `docs/superpowers/specs/2026-04-19-editing-support-design.md`

**Note on DOM API choice:** All new HTML insertion in this plan uses `Range.createContextualFragment(html)` + `appendChild` rather than the older property-assignment style. The two are equivalent for our trust model (markdown the user already trusts in their viewer), but the fragment API is the modern idiom and keeps the new code consistent. The existing `loadContent` (server.cjs:446-455) uses the older style; Task 4 replaces it.

---

## File Map

- **Modify** `spec-viewer/scripts/server.cjs` — add `PUT /content` route; add `suppressWatchUntil` and gate the broadcast; rewrite `loadContent` and add `renderBlocks` / `enterEdit` / `commitEdit` / `cancelEdit` in the inlined client script; add edit-icon and editor CSS; insert an editor-aware Esc handler that runs before the existing ToC handler and `stopPropagation`s when an editor is open.
- **Create** `spec-viewer/scripts/test-content-write.cjs` — PUT happy path, empty body 400, oversized body 400, post-deletion 500.
- **Create** `spec-viewer/scripts/test-self-write-suppression.cjs` — assert no `{type:'update'}` arrives after a PUT; assert one arrives after an external write.
- **Create** `spec-viewer/scripts/test-lex-roundtrip.cjs` — fetch `marked.min.js` from the same CDN URL the server uses, cache to `/tmp`, load in `vm`, assert `tokens.map(t=>t.raw).join('') === source` for each spec under `docs/superpowers/specs/`.
- **Modify** `spec-viewer/scripts/test-toc-shell.cjs` — extend assertions for `data-block-index`, `.edit-icon`, `enterEdit`, `commitEdit`, `cancelEdit`, the PUT save call.
- **Modify** `README.md` — mention click-to-edit feature.
- **Modify** `CLAUDE.md` — document the new architecture pieces (PUT route, suppress window, block-by-block render, Esc precedence).

---

## Task 1 — `PUT /content` endpoint

**Files:**

- Create: `spec-viewer/scripts/test-content-write.cjs`
- Modify: `spec-viewer/scripts/server.cjs:655-674` (the `http.createServer` request handler)

**Context:** Mirror the existing test pattern from `test-server.cjs` — set `SPEC_DISPLAY_FILE`, `SPEC_DISPLAY_HOST`, `SPEC_DISPLAY_PORT=0`, then `require('./server.cjs').startServer()`. The PUT endpoint must do an atomic write (write `<file>.tmp` then `fs.rename` onto the target — the watcher's filename filter at `server.cjs:631` ignores the `.tmp` filename so we won't get a spurious event from creating it). Cap body size at 5 MB.

- [ ] **Step 1: Write the failing test**

Create `spec-viewer/scripts/test-content-write.cjs`:

```js
const http = require('http');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const os = require('os');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-display-write-test-'));
const testFile = path.join(testDir, 'test.md');
fs.writeFileSync(testFile, '# Hello\n');

process.env.SPEC_DISPLAY_FILE = testFile;
process.env.SPEC_DISPLAY_HOST = '127.0.0.1';
process.env.SPEC_DISPLAY_PORT = '0';

const { startServer } = require('./server.cjs');

function request(method, urlPath, body, port) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      method,
      hostname: '127.0.0.1',
      port,
      path: urlPath,
      headers: body
        ? { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': Buffer.byteLength(body) }
        : {}
    }, (res) => {
      let data = '';
      res.on('data', (c) => data += c);
      res.on('end', () => resolve({ status: res.statusCode, body: data }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

async function runTests() {
  const server = await startServer();
  const port = server.address().port;
  try {
    // Happy path: PUT new content; file on disk matches exactly
    const newSource = '# Updated\n\nA new paragraph with utf-8: café 日本語.\n';
    const ok = await request('PUT', '/content', newSource, port);
    assert.strictEqual(ok.status, 200);
    assert.strictEqual(fs.readFileSync(testFile, 'utf8'), newSource);

    // Empty body -> 400
    const empty = await request('PUT', '/content', '', port);
    assert.strictEqual(empty.status, 400);

    // Oversized body -> 400 (server should reject before reading the whole body)
    const tooBig = 'x'.repeat(5 * 1024 * 1024 + 1);
    const big = await request('PUT', '/content', tooBig, port);
    assert.strictEqual(big.status, 400);

    // Write after the file is gone -> 500 with an error message
    fs.rmSync(testFile);
    fs.rmdirSync(testDir);
    const gone = await request('PUT', '/content', '# Anything\n', port);
    assert.strictEqual(gone.status, 500);

    console.log('All content-write tests passed');
  } finally {
    server.close();
    if (fs.existsSync(testDir)) fs.rmSync(testDir, { recursive: true });
  }
}

runTests().catch((err) => { console.error(err); process.exit(1); });
```

- [ ] **Step 2: Run the test, confirm it fails**

```bash
node spec-viewer/scripts/test-content-write.cjs
```

Expected: AssertionError on the first PUT (status 404 from the existing handler's `else` branch).

- [ ] **Step 3: Implement `PUT /content`**

In `spec-viewer/scripts/server.cjs`, modify the request handler. Insert a new branch before the `else` (404) clause:

```js
} else if (req.url === '/content' && req.method === 'PUT') {
  const declared = parseInt(req.headers['content-length'] || '0', 10);
  const MAX_BODY = 5 * 1024 * 1024;
  if (!declared || declared > MAX_BODY) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'error', message: 'Body must be between 1 byte and 5 MB' }));
    req.resume(); // drain
    return;
  }
  const chunks = [];
  let received = 0;
  req.on('data', (chunk) => {
    received += chunk.length;
    if (received > MAX_BODY) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'error', message: 'Body exceeded 5 MB' }));
      req.destroy();
      return;
    }
    chunks.push(chunk);
  });
  req.on('end', () => {
    if (res.writableEnded) return;
    const body = Buffer.concat(chunks).toString('utf8');
    if (body.length === 0) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'error', message: 'Body must not be empty' }));
      return;
    }
    try {
      const tmp = file + '.tmp';
      fs.writeFileSync(tmp, body, 'utf8');
      fs.renameSync(tmp, file);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok' }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'error', message: String(err.message || err) }));
    }
  });
}
```

(Suppression flag goes in the next task — keep this step focused on the write.)

- [ ] **Step 4: Run the test, confirm it passes**

```bash
node spec-viewer/scripts/test-content-write.cjs
```

Expected: `All content-write tests passed`.

- [ ] **Step 5: Run the existing server test to confirm no regression**

```bash
node spec-viewer/scripts/test-server.cjs
```

Expected: `All HTTP server tests passed`.

- [ ] **Step 6: Commit**

```bash
git add spec-viewer/scripts/server.cjs spec-viewer/scripts/test-content-write.cjs
git commit -m "feat(server): add PUT /content endpoint with atomic write"
```

---

## Task 2 — Self-write suppression flag

**Files:**

- Create: `spec-viewer/scripts/test-self-write-suppression.cjs`
- Modify: `spec-viewer/scripts/server.cjs:614-620` (the `broadcast` function) and the PUT handler from Task 1

**Context:** `fs.watch` on the parent dir fires after our own `fs.renameSync`. The watcher debounces by 200ms (`server.cjs:626-637`), so the broadcast can land up to ~200ms after the write — plus fsync slop. Spec calls for a 1500ms suppression window. Set the flag *before* the write so the flag is already live by the time the watcher event arrives.

- [ ] **Step 1: Write the failing test**

Create `spec-viewer/scripts/test-self-write-suppression.cjs`:

```js
const http = require('http');
const net = require('net');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const os = require('os');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-display-suppress-test-'));
const testFile = path.join(testDir, 'test.md');
fs.writeFileSync(testFile, '# Original\n');

process.env.SPEC_DISPLAY_FILE = testFile;
process.env.SPEC_DISPLAY_HOST = '127.0.0.1';
process.env.SPEC_DISPLAY_PORT = '0';

const { startServer, OPCODES } = require('./server.cjs');

function connectWs(port) {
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
      if (data.toString().includes('101')) resolve(socket);
      else reject(new Error('WS upgrade failed'));
    });
    socket.on('error', reject);
  });
}

function listenForUpdates(socket) {
  const updates = [];
  socket.on('data', (data) => {
    const opcode = data[0] & 0x0F;
    if (opcode !== OPCODES.TEXT) return;
    const len = data[1] & 0x7F;
    const payload = data.slice(2, 2 + len).toString();
    try {
      const msg = JSON.parse(payload);
      if (msg.type === 'update') updates.push(msg);
    } catch (_) { /* ignore */ }
  });
  return updates;
}

function putContent(port, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      method: 'PUT',
      hostname: '127.0.0.1',
      port,
      path: '/content',
      headers: { 'Content-Type': 'text/plain', 'Content-Length': Buffer.byteLength(body) }
    }, (res) => {
      res.on('data', () => {});
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function runTests() {
  const server = await startServer();
  const port = server.address().port;
  try {
    const ws = await connectWs(port);
    const updates = listenForUpdates(ws);

    // PUT our own content; should NOT broadcast within the suppression window
    const status = await putContent(port, '# From PUT\n');
    assert.strictEqual(status, 200);
    await sleep(1000); // well within the 1500ms window
    assert.strictEqual(updates.length, 0, 'PUT should not trigger a broadcast');

    // After the suppression window expires, an external write should broadcast normally
    await sleep(800); // total ~1800ms since PUT — beyond the 1500ms window
    fs.writeFileSync(testFile, '# From external\n');

    // Wait for the watcher debounce + a margin
    await sleep(700);
    assert.strictEqual(updates.length, 1, 'External write should trigger one broadcast');

    ws.destroy();
    console.log('All self-write suppression tests passed');
  } finally {
    server.close();
    fs.rmSync(testDir, { recursive: true });
  }
}

runTests().catch((err) => { console.error(err); process.exit(1); });
```

- [ ] **Step 2: Run the test, confirm it fails**

```bash
node spec-viewer/scripts/test-self-write-suppression.cjs
```

Expected: AssertionError — `updates.length` is 1 after the PUT (no suppression yet).

- [ ] **Step 3: Add the suppression flag and gate the broadcast**

In `spec-viewer/scripts/server.cjs`:

(a) Inside `startServer()`, near the top of the function (alongside `lastActivity`, `clients`, etc.), declare the flag:

```js
let suppressWatchUntil = 0;
```

(b) Modify `broadcast` (currently `server.cjs:614-620`) to bail when suppressed:

```js
function broadcast(msg) {
  if (Date.now() < suppressWatchUntil) return;
  const payload = Buffer.from(JSON.stringify(msg));
  const frame = encodeFrame(OPCODES.TEXT, payload);
  for (const socket of clients) {
    socket.write(frame);
  }
}
```

(c) Inside the PUT handler from Task 1, set the flag immediately before the atomic write (between body validation and the write):

```js
suppressWatchUntil = Date.now() + 1500;
try {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, body, 'utf8');
  fs.renameSync(tmp, file);
  // ...
}
```

If the write throws, the flag is still live for the rest of the window. That's fine — no broadcast was about to fire, and the flag self-clears via timestamp.

- [ ] **Step 4: Run the test, confirm it passes**

```bash
node spec-viewer/scripts/test-self-write-suppression.cjs
```

Expected: `All self-write suppression tests passed`.

- [ ] **Step 5: Re-run the file-watch and content-write tests**

```bash
node spec-viewer/scripts/test-file-watch.cjs
node spec-viewer/scripts/test-content-write.cjs
```

Expected: both pass (file-watch test never PUTs, so suppression is irrelevant to it).

- [ ] **Step 6: Commit**

```bash
git add spec-viewer/scripts/server.cjs spec-viewer/scripts/test-self-write-suppression.cjs
git commit -m "feat(server): suppress watcher broadcasts for 1500ms after own writes"
```

---

## Task 3 — Lex/join roundtrip regression test

**Files:**

- Create: `spec-viewer/scripts/test-lex-roundtrip.cjs`

**Context:** The whole-file PUT model assumes `tokens.map(t => t.raw).join('') === source` for any markdown `marked.lexer` accepts. If a future `marked` release ever drops trailing whitespace from a token's `.raw`, edits would silently shift the rest of the file. This test pulls the same `marked.min.js` the server's HTML loads (CDN URL `https://cdn.jsdelivr.net/npm/marked/marked.min.js` — see `server.cjs:86`), evaluates it in a Node `vm` context, and asserts the roundtrip on every spec under `docs/superpowers/specs/`. This is a regression test for an external library; there is no failing-test-first step.

Network is required on first run; the script caches `marked.min.js` to `/tmp/spec-viewer-test-marked.min.js` after the first download. The cache file is deliberately not in the repo to keep zero-deps.

- [ ] **Step 1: Write the test**

Create `spec-viewer/scripts/test-lex-roundtrip.cjs`:

```js
const https = require('https');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const os = require('os');
const assert = require('assert');

const MARKED_URL = 'https://cdn.jsdelivr.net/npm/marked/marked.min.js';
const cachePath = path.join(os.tmpdir(), 'spec-viewer-test-marked.min.js');

function fetchFollowingRedirects(url, maxRedirects = 5) {
  return new Promise((resolve, reject) => {
    function go(currentUrl, hops) {
      https.get(currentUrl, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          if (hops <= 0) return reject(new Error('Too many redirects'));
          const next = new URL(res.headers.location, currentUrl).toString();
          res.resume();
          return go(next, hops - 1);
        }
        if (res.statusCode !== 200) {
          return reject(new Error('CDN returned ' + res.statusCode));
        }
        let data = '';
        res.on('data', (c) => data += c);
        res.on('end', () => resolve(data));
      }).on('error', reject);
    }
    go(url, maxRedirects);
  });
}

async function loadMarked() {
  let src;
  if (fs.existsSync(cachePath)) {
    src = fs.readFileSync(cachePath, 'utf8');
  } else {
    src = await fetchFollowingRedirects(MARKED_URL);
    fs.writeFileSync(cachePath, src);
  }
  const ctx = { console };
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  if (!ctx.marked || typeof ctx.marked.lexer !== 'function') {
    throw new Error('marked.lexer not available after evaluating CDN bundle');
  }
  return ctx.marked;
}

async function runTests() {
  const marked = await loadMarked();
  const specsDir = path.resolve(__dirname, '..', '..', 'docs', 'superpowers', 'specs');
  const specs = fs.readdirSync(specsDir).filter((f) => f.endsWith('.md'));
  assert(specs.length > 0, 'expected at least one spec to test against');

  for (const file of specs) {
    const full = path.join(specsDir, file);
    const src = fs.readFileSync(full, 'utf8');
    const tokens = marked.lexer(src);
    const joined = tokens.map((t) => t.raw).join('');
    assert.strictEqual(joined, src, 'roundtrip drift in ' + file);
  }

  console.log('All lex roundtrip tests passed (' + specs.length + ' specs)');
}

runTests().catch((err) => { console.error(err); process.exit(1); });
```

- [ ] **Step 2: Run the test, confirm it passes**

```bash
node spec-viewer/scripts/test-lex-roundtrip.cjs
```

Expected (first run): downloads `marked.min.js` to `/tmp` then prints `All lex roundtrip tests passed (N specs)` where N matches the count under `docs/superpowers/specs/`.

If it fails: the assumption is wrong for the current `marked` version — STOP and surface to the human. The block-by-block model in this plan depends on this property holding.

- [ ] **Step 3: Commit**

```bash
git add spec-viewer/scripts/test-lex-roundtrip.cjs
git commit -m "test: assert marked.lexer .raw roundtrips byte-exact"
```

---

## Task 4 — Block-by-block render with runtime guardrail

**Files:**

- Modify: `spec-viewer/scripts/server.cjs:446-455` (the inlined `loadContent` function in `buildHtml`)
- Modify: `spec-viewer/scripts/server.cjs` — add CSS for `.block` in the `<style>` block
- Modify: `spec-viewer/scripts/test-toc-shell.cjs` — extend assertions

**Context:** Today, `loadContent` injects `marked.parse(md)` into `#content` as one HTML blob. Replace this with a `renderBlocks(md)` function that lexes once, renders each top-level token via `marked.parser([token])`, and wraps each in a per-block container. Stash `tokens` in module scope so the editor can read `.raw`. As a runtime guardrail (since the lex/join roundtrip is the load-bearing assumption), warn in the console if `tokens.map(t=>t.raw).join('') !== md`.

Re-rendering must keep ToC behavior identical — call `buildToc()` and `setupObserver()` after replacing `#content`'s children.

Use `Range.createContextualFragment()` for HTML insertion so the new code follows the modern API throughout.

- [ ] **Step 1: Update `test-toc-shell.cjs` with the new failing assertions**

Add the following near the end of the existing `runTests()` body in `spec-viewer/scripts/test-toc-shell.cjs`, alongside the existing assertions:

```js
assert(index.body.includes('data-block-index'), 'served HTML should declare data-block-index');
assert(index.body.includes('renderBlocks'), 'served HTML should define renderBlocks');
assert(index.body.includes('createContextualFragment'), 'served HTML should use createContextualFragment for HTML insertion');
```

- [ ] **Step 2: Run the test, confirm it fails**

```bash
node spec-viewer/scripts/test-toc-shell.cjs
```

Expected: AssertionError on the new assertions.

- [ ] **Step 3: Add `.block` CSS in the `<style>` block of `buildHtml`**

In `spec-viewer/scripts/server.cjs`, inside the `<style>` section (find the existing rules for `#content`), add:

```css
.block { position: relative; }
```

(Edit-icon CSS comes in Task 5 — keep this step minimal.)

- [ ] **Step 4: Add a small `setHtml` helper near the top of the inlined script**

Right after `var HLJS_DARK = ...` declarations (around `server.cjs:407-408`), add:

```js
function setHtml(el, html) {
  while (el.firstChild) el.removeChild(el.firstChild);
  if (!html) return;
  var range = document.createRange();
  range.selectNodeContents(el);
  el.appendChild(range.createContextualFragment(html));
}
```

This is the one HTML-insertion primitive used by all new code.

- [ ] **Step 5: Replace `loadContent` with the block-by-block renderer**

Replace the body of `loadContent` (`server.cjs:446-455`) and add `renderBlocks` plus the `tokens` state above it:

```js
var tokens = [];

function renderBlocks(source) {
  tokens = marked.lexer(source);

  // Runtime guardrail: the whole-file PUT model depends on .raw roundtripping.
  var joined = tokens.map(function (t) { return t.raw; }).join('');
  if (joined !== source) {
    console.warn('[spec-viewer] marked.lexer .raw roundtrip drifted — edits may corrupt the file.');
  }

  var container = document.getElementById('content');
  while (container.firstChild) container.removeChild(container.firstChild);

  for (var i = 0; i < tokens.length; i++) {
    var wrapper = document.createElement('div');
    wrapper.className = 'block';
    wrapper.setAttribute('data-block-index', String(i));
    setHtml(wrapper, marked.parser([tokens[i]]));
    container.appendChild(wrapper);
  }
}

function loadContent() {
  fetch('/content')
    .then(function (r) { return r.text(); })
    .then(function (md) {
      renderBlocks(md);
      var items = buildToc();
      setupObserver(items);
    })
    .catch(console.error);
}
```

Note: `marked.parser([token])` is the documented way to render a single token — it expects an array.

- [ ] **Step 6: Run the test, confirm it passes**

```bash
node spec-viewer/scripts/test-toc-shell.cjs
```

Expected: PASS.

- [ ] **Step 7: Manual smoke check**

```bash
spec-viewer/scripts/start-server.sh /Users/harsho/PARA/1_Projects/spec-displayer/docs/superpowers/specs/2026-04-19-editing-support-design.md
```

Open the URL. Verify:
- The page renders the same as before (no edit affordance is added in this task — visual diff should be zero).
- The DOM under `#content` shows one `<div class="block" data-block-index="N">` per top-level block (inspect in devtools).
- ToC sidebar still works (sections highlight on scroll, click navigates).
- No `[spec-viewer]` warning in the console (Task 3 should have already proven the assumption holds).

Stop the server: `spec-viewer/scripts/stop-server.sh <port>`.

- [ ] **Step 8: Commit**

```bash
git add spec-viewer/scripts/server.cjs spec-viewer/scripts/test-toc-shell.cjs
git commit -m "feat(client): render markdown block-by-block via marked.lexer"
```

---

## Task 5 — Edit icon affordance

**Files:**

- Modify: `spec-viewer/scripts/server.cjs` — `<style>` block (extend `.block` CSS, add `.edit-icon`); `renderBlocks` (inject the icon into each wrapper)
- Modify: `spec-viewer/scripts/test-toc-shell.cjs`

**Context:** Pure visual affordance — no edit logic yet. Hovering a block reveals an edit button absolutely-positioned in the right margin. Clicking does nothing in this task (wired up in Task 6). Use a unicode pencil (✎) for the icon — no extra asset files.

- [ ] **Step 1: Add the failing assertions**

Extend `spec-viewer/scripts/test-toc-shell.cjs`:

```js
assert(index.body.includes('edit-icon'), 'served HTML should have .edit-icon class');
assert(index.body.includes('aria-label="Edit block"') || index.body.includes("aria-label='Edit block'"),
       'edit icon needs an accessible label');
```

- [ ] **Step 2: Run the test, confirm it fails**

```bash
node spec-viewer/scripts/test-toc-shell.cjs
```

Expected: AssertionError on `edit-icon`.

- [ ] **Step 3: Inspect the existing theme system to find the right CSS variable names**

Before writing the new CSS rules, read the existing `<style>` section to see whether the project uses CSS custom properties (e.g. `--text`, `--surface`, `--border`, `--muted`, `--accent`) or hard-coded colors per `[data-theme]` rule:

```bash
grep -nE 'var\(--|^[[:space:]]*--[a-z]' spec-viewer/scripts/server.cjs | head -40
```

If custom properties exist, use them. If the project uses theme-attribute selectors like `[data-theme="dark"] .foo { color: ... }`, mirror that pattern and define both light and dark rules for the new selectors. Don't introduce CSS variables that aren't already there.

- [ ] **Step 4: Add CSS for the edit icon**

In `spec-viewer/scripts/server.cjs`, in the `<style>` block alongside `.block { position: relative; }`, add the rules below. Substitute the actual variable names or theme selectors discovered in Step 3:

```css
.edit-icon {
  position: absolute;
  top: 0;
  right: -2.25rem;
  width: 1.75rem;
  height: 1.75rem;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--muted);
  border-radius: 4px;
  font-size: 0.95rem;
  line-height: 1;
  cursor: pointer;
  visibility: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
}
.block:hover > .edit-icon { visibility: visible; }
.edit-icon:hover { color: var(--text); border-color: var(--text); }
.block.editing > .edit-icon { display: none; }
@media (max-width: 900px) {
  .edit-icon { right: 0.25rem; top: 0.25rem; }
}
```

- [ ] **Step 5: Inject the icon into each block wrapper**

In `renderBlocks` (modified in Task 4), append the icon button after the block content is set:

```js
for (var i = 0; i < tokens.length; i++) {
  var wrapper = document.createElement('div');
  wrapper.className = 'block';
  wrapper.setAttribute('data-block-index', String(i));
  setHtml(wrapper, marked.parser([tokens[i]]));

  var icon = document.createElement('button');
  icon.type = 'button';
  icon.className = 'edit-icon';
  icon.setAttribute('aria-label', 'Edit block');
  icon.textContent = '\u270E'; // ✎
  wrapper.appendChild(icon);

  container.appendChild(wrapper);
}
```

- [ ] **Step 6: Run the test, confirm it passes**

```bash
node spec-viewer/scripts/test-toc-shell.cjs
```

Expected: PASS.

- [ ] **Step 7: Manual smoke check**

Start the server on a real spec. Hover over a paragraph → pencil icon appears in the right margin. Move mouse away → icon hides. Click does nothing yet — that's correct. Theme toggle (sun/moon) works and the icon is visible in both themes.

Stop the server when done.

- [ ] **Step 8: Commit**

```bash
git add spec-viewer/scripts/server.cjs spec-viewer/scripts/test-toc-shell.cjs
git commit -m "feat(client): hover-revealed edit icon on each block"
```

---

## Task 6 — `enterEdit` and `cancelEdit`

**Files:**

- Modify: `spec-viewer/scripts/server.cjs` — `<style>` block (textarea + buttons); inlined script (`enterEdit`, `cancelEdit`, icon click handler, Esc handler)
- Modify: `spec-viewer/scripts/test-toc-shell.cjs`

**Context:** Click the icon → swap the block's contents (icon + rendered html) for a `<textarea>` pre-filled with `tokens[i].raw` and a Save/Cancel button row. Esc cancels. Save button click calls a `commitEdit` stub that delegates to `cancelEdit` for now (real save comes in Task 7). Critical detail: the editor's Esc handler must run *before* the existing ToC drawer Esc handler at `server.cjs:560-564`, and must `stopPropagation()` when an editor is open. Adding the new listener with `{ capture: true }` makes it run before the bubble-phase listener.

- [ ] **Step 1: Add the failing assertions**

Extend `spec-viewer/scripts/test-toc-shell.cjs`:

```js
assert(index.body.includes('enterEdit'), 'served HTML should define enterEdit');
assert(index.body.includes('cancelEdit'), 'served HTML should define cancelEdit');
assert(index.body.includes('block-editor'), 'served HTML should have .block-editor CSS class');
```

- [ ] **Step 2: Run the test, confirm it fails**

```bash
node spec-viewer/scripts/test-toc-shell.cjs
```

Expected: AssertionError on the new assertions.

- [ ] **Step 3: Add CSS for the inline editor**

In the `<style>` block (same caveat as Task 5 about variable names — adapt to the existing theme system):

```css
.block-editor {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  margin: 0.5rem 0;
}
.block-editor textarea {
  width: 100%;
  min-height: 4em;
  padding: 0.6rem 0.75rem;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 0.95em;
  line-height: 1.5;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--surface);
  color: var(--text);
  resize: vertical;
}
.block-editor textarea:focus { outline: 2px solid var(--accent); outline-offset: -1px; }
.block-editor-actions { display: flex; gap: 0.5rem; align-items: center; }
.block-editor-actions button {
  padding: 0.35rem 0.85rem;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--surface);
  color: var(--text);
  cursor: pointer;
  font: inherit;
}
.block-editor-actions button.save { background: var(--accent); color: #fff; border-color: transparent; }
.block-editor-error { color: #c0392b; font-size: 0.9em; flex: 1; }
```

- [ ] **Step 4: Add `enterEdit` / `cancelEdit` and wire the icon click**

Inside the inlined script in `buildHtml` (after `renderBlocks`), add:

```js
function autosize(textarea) {
  textarea.style.height = 'auto';
  textarea.style.height = textarea.scrollHeight + 'px';
}

function enterEdit(i) {
  var wrapper = document.querySelector('.block[data-block-index="' + i + '"]');
  if (!wrapper || wrapper.classList.contains('editing')) return;
  wrapper.classList.add('editing');

  while (wrapper.firstChild) wrapper.removeChild(wrapper.firstChild);

  var editor = document.createElement('div');
  editor.className = 'block-editor';

  var textarea = document.createElement('textarea');
  textarea.value = tokens[i].raw;
  textarea.addEventListener('input', function () { autosize(textarea); });

  var actions = document.createElement('div');
  actions.className = 'block-editor-actions';

  var save = document.createElement('button');
  save.type = 'button';
  save.className = 'save';
  save.textContent = 'Save';
  save.addEventListener('click', function () { commitEdit(i); });

  var cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'cancel';
  cancel.textContent = 'Cancel';
  cancel.addEventListener('click', function () { cancelEdit(i); });

  var error = document.createElement('span');
  error.className = 'block-editor-error';
  error.hidden = true;

  actions.appendChild(save);
  actions.appendChild(cancel);
  actions.appendChild(error);

  editor.appendChild(textarea);
  editor.appendChild(actions);
  wrapper.appendChild(editor);

  textarea.focus();
  autosize(textarea);

  textarea.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      commitEdit(i);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      cancelEdit(i);
    }
  });
}

function cancelEdit(i) {
  var wrapper = document.querySelector('.block[data-block-index="' + i + '"]');
  if (!wrapper) return;
  wrapper.classList.remove('editing');
  setHtml(wrapper, marked.parser([tokens[i]]));

  var icon = document.createElement('button');
  icon.type = 'button';
  icon.className = 'edit-icon';
  icon.setAttribute('aria-label', 'Edit block');
  icon.textContent = '\u270E';
  wrapper.appendChild(icon);
}

// commitEdit is implemented in the next task. Stub it for now so Save doesn't
// throw — clicking Save behaves like Cancel until Task 7.
function commitEdit(i) { cancelEdit(i); }
```

Wire icon clicks via event delegation on `#content` (more robust than per-icon listeners — re-renders won't strand handlers). Add this near the end of the inlined script, right after `loadContent()`:

```js
document.getElementById('content').addEventListener('click', function (e) {
  var icon = e.target.closest('.edit-icon');
  if (!icon) return;
  var wrapper = icon.closest('.block');
  if (!wrapper) return;
  var i = parseInt(wrapper.getAttribute('data-block-index'), 10);
  if (!isNaN(i)) enterEdit(i);
});
```

Add the editor-aware Esc handler with `{ capture: true }` so it precedes the existing ToC handler at `server.cjs:560-564`:

```js
document.addEventListener('keydown', function (e) {
  if (e.key !== 'Escape') return;
  var openEditor = document.querySelector('.block.editing');
  if (!openEditor) return;
  e.stopPropagation();
  e.preventDefault();
  var i = parseInt(openEditor.getAttribute('data-block-index'), 10);
  if (!isNaN(i)) cancelEdit(i);
}, { capture: true });
```

- [ ] **Step 5: Run the test, confirm it passes**

```bash
node spec-viewer/scripts/test-toc-shell.cjs
```

Expected: PASS.

- [ ] **Step 6: Manual smoke check**

Start the server on a real spec. Verify:
- Hover a paragraph, click the pencil icon → block becomes a textarea pre-filled with the markdown source for that block (verify it's the same text the editor would show in the file).
- Esc cancels — block returns to rendered form.
- Cancel button cancels.
- Save button currently behaves like Cancel (it calls the stub) — that's expected.
- Open the ToC drawer (left side button), click an edit icon, then hit Esc — the editor closes; the ToC drawer stays open. (Confirms `stopPropagation` works.)
- Try a heading, list, code block, blockquote. Each one should put its raw markdown into the textarea.
- No console errors.

- [ ] **Step 7: Commit**

```bash
git add spec-viewer/scripts/server.cjs spec-viewer/scripts/test-toc-shell.cjs
git commit -m "feat(client): inline block editor with cancel and Esc precedence"
```

---

## Task 7 — `commitEdit` and the save flow

**Files:**

- Modify: `spec-viewer/scripts/server.cjs` — replace the `commitEdit` stub from Task 6; add document-level click-outside-to-save listener
- Modify: `spec-viewer/scripts/test-toc-shell.cjs`

**Context:** Real `commitEdit(i)` mutates `tokens[i].raw`, joins all `.raw` to a fresh source, PUTs to `/content`, and on success calls `renderBlocks(newSource)` and restores scroll. On error, leaves the editor open and shows the message inline. Click-outside-to-save: a document-level listener that checks if the click target is outside any open `.block.editing` and commits if so. Critical: clicks on Save and Cancel buttons must NOT count as "outside" — the button handlers handle those, and the document listener must only fire when the click landed elsewhere.

- [ ] **Step 1: Add the failing assertion**

Extend `spec-viewer/scripts/test-toc-shell.cjs`:

```js
assert(/fetch\(['"]\/content['"],\s*\{\s*method:\s*['"]PUT['"]/.test(index.body),
       'served HTML should PUT to /content from commitEdit');
```

- [ ] **Step 2: Run the test, confirm it fails**

```bash
node spec-viewer/scripts/test-toc-shell.cjs
```

Expected: AssertionError on the PUT regex.

- [ ] **Step 3: Replace the `commitEdit` stub with the real implementation**

In the inlined script, replace `function commitEdit(i) { cancelEdit(i); }` with:

```js
function commitEdit(i) {
  var wrapper = document.querySelector('.block[data-block-index="' + i + '"]');
  if (!wrapper) return;
  var textarea = wrapper.querySelector('.block-editor textarea');
  var errorEl = wrapper.querySelector('.block-editor-error');
  if (!textarea) return;

  var newRaw = textarea.value;
  if (newRaw === tokens[i].raw) {
    cancelEdit(i);
    return;
  }

  var savedRaw = tokens[i].raw;
  tokens[i].raw = newRaw;
  var newSource = tokens.map(function (t) { return t.raw; }).join('');

  var scrollY = window.scrollY;

  fetch('/content', {
    method: 'PUT',
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    body: newSource
  }).then(function (r) {
    if (!r.ok) {
      return r.text().then(function (msg) { throw new Error(msg || ('HTTP ' + r.status)); });
    }
    return r.text();
  }).then(function () {
    renderBlocks(newSource);
    var items = buildToc();
    setupObserver(items);
    window.scrollTo(0, scrollY);
  }).catch(function (err) {
    tokens[i].raw = savedRaw;
    if (errorEl) {
      errorEl.hidden = false;
      errorEl.textContent = 'Save failed: ' + (err.message || err);
    } else {
      console.error('Save failed:', err);
    }
  });
}
```

- [ ] **Step 4: Add the click-outside-to-save handler**

Below the icon-click delegation (added in Task 6), add:

```js
document.addEventListener('mousedown', function (e) {
  if (e.button !== 0) return; // ignore non-primary buttons
  var openEditors = document.querySelectorAll('.block.editing');
  for (var k = 0; k < openEditors.length; k++) {
    var wrapper = openEditors[k];
    if (wrapper.contains(e.target)) continue; // click landed inside the editor
    var i = parseInt(wrapper.getAttribute('data-block-index'), 10);
    if (!isNaN(i)) commitEdit(i);
  }
});
```

Why `mousedown` and not `click`: a mousedown outside that becomes a drag (e.g., starting a text selection on another paragraph) should still commit at mousedown time, not after the drag. Also `click` won't fire if the user mousedown-drags-mouseup to a different element.

- [ ] **Step 5: Run the test, confirm it passes**

```bash
node spec-viewer/scripts/test-toc-shell.cjs
```

Expected: PASS.

- [ ] **Step 6: Manual smoke check (full editing loop)**

Start the server on a *copy* of a real spec so a botched save doesn't corrupt the original:

```bash
cp docs/superpowers/specs/2026-04-19-editing-support-design.md /tmp/edit-test.md
spec-viewer/scripts/start-server.sh /tmp/edit-test.md
```

Verify each scenario:
- Edit a paragraph, hit Cmd+Enter → file at `/tmp/edit-test.md` reflects the change (`grep` for the changed text); page re-renders cleanly; scroll position preserved.
- Edit a heading, click Save → ToC item updates with the new heading text.
- Edit a list, click outside the editor (e.g., on a paragraph) → save fires, file updates.
- Edit a code block, hit Cmd+Enter → save works; syntax highlighting returns after re-render.
- Edit, hit Esc → no file change.
- Edit, click Cancel → no file change.
- Edit, then in another terminal `echo "# New" > /tmp/edit-test.md` → page reloads (after the suppression window expires), draft is lost. This is the documented limitation.
- Edit, save, immediately edit again and save again → no phantom reload between the two saves (suppression window covers both).
- Save error path: `chmod 444 /tmp/edit-test.md`, edit, save → editor stays open with the inline error message; restore with `chmod 644 /tmp/edit-test.md`.

Stop the server.

- [ ] **Step 7: Commit**

```bash
git add spec-viewer/scripts/server.cjs spec-viewer/scripts/test-toc-shell.cjs
git commit -m "feat(client): commitEdit PUTs full source and re-renders"
```

---

## Task 8 — Documentation

**Files:**

- Modify: `README.md`
- Modify: `CLAUDE.md`

**Context:** Per the project's CLAUDE.md docs rule, when finishing a development branch, README and CLAUDE.md must reflect the new feature. The new editing surface is user-visible (README) and changes architecture (CLAUDE.md).

- [ ] **Step 1: Update README.md**

Read the current README first:

```bash
cat README.md
```

Add a feature bullet (or a short paragraph) describing inline editing in the existing tone and structure. At minimum mention: hover a block → edit icon → click → textarea → Cmd+Enter / click Save / click outside to commit; Esc / click Cancel to discard. Note the documented limitation (single-editor; external file changes during an active edit drop the draft).

- [ ] **Step 2: Update CLAUDE.md**

Read the current CLAUDE.md:

```bash
cat CLAUDE.md
```

Update the Architecture section to reflect:
- `server.cjs` now also handles `PUT /content` (atomic temp-file + rename) and tracks `suppressWatchUntil` to skip self-triggered watcher broadcasts within 1500ms of a write.
- The HTML shell renders block-by-block: `marked.lexer(source)` → render each top-level token via `marked.parser([token])` into a `<div class="block" data-block-index="i">`. The `tokens` array is held in module scope so editors can read `.raw`. HTML insertion uses a small `setHtml(el, html)` helper backed by `Range.createContextualFragment`.
- The editor swaps a block's contents for a textarea + Save/Cancel buttons. Save = Cmd+Enter, click on Save, or `mousedown` outside the editor. Cancel = Esc or click on Cancel. The editor's Esc handler is registered with `{ capture: true }` so it precedes the existing ToC drawer Esc handler at `server.cjs:560` and `stopPropagation`s when an editor is open.
- The whole-file PUT model depends on `tokens.map(t=>t.raw).join('') === source`. `test-lex-roundtrip.cjs` protects the assumption against future `marked` upgrades; `renderBlocks` also emits a console warning at runtime if it ever drifts.

Update the Tests section to list the new test scripts:

```
node spec-viewer/scripts/test-content-write.cjs           # PUT /content (success + 400/500 cases)
node spec-viewer/scripts/test-self-write-suppression.cjs  # own writes don't broadcast; external ones do
node spec-viewer/scripts/test-lex-roundtrip.cjs           # marked.lexer .raw roundtrips byte-exact (network on first run)
```

- [ ] **Step 3: Verify the docs match reality**

```bash
git diff README.md CLAUDE.md
```

Read the diff. Confirm: every command, flag, and behavior referenced is one that exists after Tasks 1–7. Remove anything that drifted.

- [ ] **Step 4: Commit**

```bash
git add README.md CLAUDE.md
git commit -m "docs: document inline block editing"
```

---

## Final Verification

Before declaring the branch ready for review/merge, run every test in sequence:

```bash
node spec-viewer/scripts/test-slug.cjs
node spec-viewer/scripts/test-websocket.cjs
node spec-viewer/scripts/test-server.cjs
node spec-viewer/scripts/test-toc-shell.cjs
node spec-viewer/scripts/test-file-watch.cjs
node spec-viewer/scripts/test-lifecycle.cjs
node spec-viewer/scripts/test-browser-open.cjs
node spec-viewer/scripts/test-content-write.cjs
node spec-viewer/scripts/test-self-write-suppression.cjs
node spec-viewer/scripts/test-lex-roundtrip.cjs
bash spec-viewer/scripts/test-start-server.sh
bash spec-viewer/scripts/test-stop-server.sh
```

Every script must print its success line and exit 0. If any fail, that's a blocker — diagnose root cause before declaring done.

Then re-run the full manual smoke test from Task 7 Step 6 on a real spec.
