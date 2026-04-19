# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

`spec-viewer` is a Claude Code skill that opens a markdown file in the browser with live reload. The skill itself lives in `spec-viewer/` and is consumed by symlinking that directory into `~/.claude/skills/spec-viewer`.

The whole runtime is **Node.js stdlib only** — no `package.json`, no `npm install`. Browser-side libraries (marked, highlight.js, Inter font) are loaded from CDNs at page render. Keep this constraint when modifying — do not introduce npm dependencies.

## YOU MUST WORK IN A WORKTREE

This project directory is symlinked into `~/.claude/skills/spec-viewer`, so its working tree is **live for every other Claude Code session** that uses the spec-viewer skill. Editing files in this checkout while another session is reading or running the skill will hand them a half-built version of `server.cjs` — they will hit broken pages, missing test files, etc.

**Never modify files in this checkout for in-progress work.** When starting any code change, first create a worktree under `.worktrees/` (gitignored) and do all editing, testing, and committing there:

```bash
git worktree add .worktrees/<feature-name> -b wip/<feature-name>
```

Work, test, and commit inside `.worktrees/<feature-name>/`. The main checkout stays at the released `main` so other sessions get a stable skill. Merge back into `main` only when the feature is complete and validated. Documentation-only changes that don't touch `spec-viewer/` (e.g., editing files under `docs/`) are safe in the main checkout.

## Running the skill manually

```bash
spec-viewer/scripts/start-server.sh /absolute/path/to/file.md
# => {"type":"server-started","port":<n>,"pid":<n>,"url":"http://127.0.0.1:<n>","file":"..."}

spec-viewer/scripts/stop-server.sh <port>
# => {"status":"stopped"}
```

`start-server.sh` resolves the file to an absolute path, captures the grandparent PID (the Claude Code harness) into `SPEC_DISPLAY_OWNER_PID`, then `nohup`s `node server.cjs`. It tails the log file for the `server-started` JSON line so the caller gets the URL synchronously. Server PID is recorded at `/tmp/spec-display-<port>.pid` for `stop-server.sh` to find.

## Tests

Run the full suite at once:

```bash
bash spec-viewer/scripts/run-all-tests.sh
```

Or run individual scripts under `spec-viewer/scripts/`:

```bash
node spec-viewer/scripts/test-slug.cjs
node spec-viewer/scripts/test-websocket.cjs             # RFC 6455 frame round-trip + accept-key vector
node spec-viewer/scripts/test-server.cjs                # HTTP routes (/, /content, 404)
node spec-viewer/scripts/test-toc-shell.cjs             # asserts on the served HTML shell
node spec-viewer/scripts/test-file-watch.cjs            # writes file, expects WS update broadcast
node spec-viewer/scripts/test-lifecycle.cjs             # PID file + JSON output + cleanup
node spec-viewer/scripts/test-browser-open.cjs          # platform → open / xdg-open
node spec-viewer/scripts/test-content-write.cjs         # PUT /content (success + 400/500 cases)
node spec-viewer/scripts/test-self-write-suppression.cjs # own writes don't broadcast; external ones do
node spec-viewer/scripts/test-lex-roundtrip.cjs         # marked.lexer .raw roundtrips byte-exact (network on first run)
bash spec-viewer/scripts/test-start-server.sh
bash spec-viewer/scripts/test-stop-server.sh
```

Tests bind to ephemeral ports via `SPEC_DISPLAY_PORT=0`, set `SPEC_DISPLAY_NO_OPEN=1` to skip the browser-tab open, and clean up their tempdirs. The `run-all-tests.sh` runner exits with the count of pass/fail.

## Architecture

`server.cjs` is the entire backend. One file, four concerns:

1. **WebSocket from scratch** — `computeAcceptKey`, `encodeFrame`, `decodeFrame`, `OPCODES`. The `http.Server` `upgrade` event handles the handshake; no `ws` package. Client frames must be masked (per RFC); server frames are not. Ping/pong and close are handled inline.

2. **File watching** — `fs.watch` is set on the **parent directory** with a filename filter, not on the file itself. This is deliberate: `fs.watch` on a single file is unreliable on macOS after editors that delete-and-recreate (most of them). A 200ms debounce coalesces rapid events into one `{type:'update'}` broadcast. If the watcher errors (e.g. the directory disappears), `pollUntilExists` retries every 500ms until the file reappears. `server.close` was wrapped to tear down the watcher and any open WS sockets synchronously, so tests can exit cleanly.

3. **HTTP routes** — `GET /` serves the HTML shell from `buildHtml`, `GET /content` serves the raw markdown, `PUT /content` atomically rewrites the file (write to `<file>.tmp` then `fs.rename` onto the target — the watcher's filename filter ignores the `.tmp`). PUT has a 5 MB body cap and responds with JSON (`{status:"ok"}` or `{status:"error", message}`). Immediately before the atomic write, `suppressWatchUntil = Date.now() + 1500` is set; the `broadcast` function checks this flag and bails inside the window, so a client's own save doesn't round-trip through the watcher and fight the optimistic re-render.

4. **HTML shell** — `buildHtml(filename)` returns one big template string. The browser fetches `/content` (raw markdown) and renders **block-by-block**: `marked.lexer(source)` produces top-level tokens, then each is rendered via `marked.parser([token])` into a `<div class="block" data-block-index="i">`. The `tokens` array is held in module scope so the inline editor can read `.raw`. The whole-file PUT model depends on `tokens.map(t=>t.raw).join('') === source`; `test-lex-roundtrip.cjs` protects this assumption against future `marked` upgrades and `renderBlocks` also logs a console warning at runtime if it ever drifts. HTML insertion uses a small `setHtml(el, html)` helper backed by `Range.createContextualFragment`. The ToC is built client-side from `#content h1, h2, h3`, and an `IntersectionObserver` with `rootMargin: '0px 0px -70% 0px'` highlights the active section as the user scrolls.

The inline editor lives inside the HTML shell: hovering a block reveals a pencil edit icon (absolutely positioned in the right margin, reserved inline below 1080px viewport). Clicking the icon triggers `enterEdit(i)` which swaps the block's contents for a textarea preloaded with `tokens[i].raw` plus Save/Cancel buttons and a hidden `.block-editor-error` span. Save commits via `Cmd/Ctrl+Enter`, the Save button, or a `mousedown` outside the editor; Cancel or Esc discards. The editor's Esc handler is registered with `{ capture: true }` on `document` so it precedes the existing ToC drawer Esc handler and `stopPropagation`s when an editor is open. `commitEdit` mutates `tokens[i].raw`, joins all `.raw` values to produce the full new source, PUTs it, and on 2xx calls `renderBlocks(newSource)` wrapped in its own try/catch so a re-render failure doesn't falsely roll back tokens after a successful save.

`slug.cjs` is a tiny pure module exporting `slugify`. It is read at server startup and **inlined into the HTML** by stripping its `module.exports = ...` line — this keeps the function identical between the (Node-side) test and the browser without bundling. If you change `slug.cjs`, do not add other top-level statements that would break the regex strip in `server.cjs:7`.

## Lifecycle and cleanup

The server self-terminates under either condition (checked once a minute):

- **Owner died**: `SPEC_DISPLAY_OWNER_PID` (the Claude Code harness) is no longer alive — `process.kill(pid, 0)` throws.
- **Idle**: no HTTP or WS activity for 48 hours (`IDLE_TIMEOUT_MS`).

`touchActivity()` is called on every HTTP request and every WS frame. The PID file is removed on `server.close`.

## Conventions

- Files end in `.cjs` (project is implicit-CommonJS, no `package.json`).
- Don't add a `package.json` or any npm dependency without a discussion — the zero-deps property is the point.
- The HTML shell is a single template literal in `buildHtml`; CSS lives in a `<style>` block, JS in a `<script>` block. There is no build step. Edit it in place.
- When changing the served HTML, update `test-toc-shell.cjs` assertions if you change the structural markers it greps for.
