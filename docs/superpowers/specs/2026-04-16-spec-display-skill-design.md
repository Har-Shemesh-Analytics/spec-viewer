# Spec Display Skill — Design Document

## Purpose

A Claude Code skill that opens a markdown file (specs, plans, design docs) in a browser with full rendering, and watches the file for changes to auto-refresh. The primary use case is comfortable review of design artifacts during Claude Code sessions.

## Architecture

Two logical parts:

1. **SKILL.md** — skill definition telling Claude when/how to invoke it
2. **Scripts** — a Node.js server with bash launcher/stopper

### Flow

1. User asks to view a spec/plan file
2. Claude invokes the skill, runs `start-server.sh <filepath>`
3. Server starts on a random available port, opens the browser
4. Browser loads rendered markdown with a WebSocket connection
5. Server watches the file with `fs.watch`, sends update events over WebSocket
6. Browser swaps rendered HTML in place (no full page reload)
7. Server shuts down via: explicit `stop-server.sh`, parent PID exit, or idle timeout

### Key Decision: Client-Side Markdown Rendering

The server sends raw markdown to the browser. A client-side library (`marked` loaded from CDN) handles rendering. This means the server has **zero npm dependencies** — just Node.js stdlib.

## File Structure

```
spec-display/
  SKILL.md                 # Skill definition
  scripts/
    server.cjs             # Node.js server (~150 lines)
    start-server.sh        # Launcher script
    stop-server.sh         # Cleanup script
```

## Server (`server.cjs`)

Single-file Node.js server using only stdlib modules: `http`, `fs`, `path`, `crypto`, `child_process`.

### HTTP Endpoints

- `GET /` — serves the HTML shell (inline template)
- `GET /content` — serves the raw markdown content of the watched file

### WebSocket

- Upgrade handler on the same HTTP server (RFC 6455)
- On file change: sends `{"type": "update"}` to all connected clients
- Client receives the message, fetches `/content`, re-renders client-side

### File Watching

- `fs.watch()` on the target file
- 200ms debounce to avoid duplicate events
- Handles file deletion/recreation (common during atomic writes)

### Lifecycle

- Binds to `127.0.0.1`, port 0 (OS picks available port)
- Opens browser via platform detection: `open` on macOS, `xdg-open` on Linux
- Writes PID to `/tmp/spec-display-<port>.pid`
- Monitors parent PID — shuts down when parent exits
- 30-minute idle timeout as safety net
- Outputs JSON to stdout: `{"type": "server-started", "port": <n>, "pid": <n>, "url": "http://127.0.0.1:<n>", "file": "<path>"}`

## Launcher (`start-server.sh`)

- Validates the file path argument exists
- Starts `server.cjs` as a background process
- Captures and relays the JSON output

## Stopper (`stop-server.sh`)

- Accepts a port number as argument
- Reads PID from `/tmp/spec-display-<port>.pid`
- Kills the process
- Cleans up the PID file

## Browser Client

The HTML shell served by `GET /` is a single inline template.

### Markdown Rendering

- Loads `marked` from CDN (handles GitHub-Flavored Markdown)
- Fetches `/content` on page load, renders to HTML

### Live Reload

- Opens WebSocket to same host/port
- On `update` message: re-fetches `/content`, re-renders in place
- Reconnect logic: retry every 2 seconds if WebSocket drops

### Styling

- Clean, readable inline CSS
- Light background, max-width ~800px centered, good typography
- Syntax highlighting via `highlight.js` from CDN
- Responsive layout

### Header

- Shows the filename being viewed
- WebSocket connection status indicator (connected/reconnecting)

## Skill Definition (`SKILL.md`)

### Frontmatter

```yaml
---
name: spec-display
description: Use when the user asks to view, preview, or review a markdown spec, plan, or design document in the browser
---
```

### Claude's Responsibilities

**On invocation:**
1. Resolve the file path (relative to project root if needed)
2. Verify the file exists
3. Run `start-server.sh <absolute-path>`
4. Report the URL to the user

**On stop request:**
1. Run `stop-server.sh <port>`
2. Confirm to the user

**Automatic cleanup:** Server self-terminates via parent PID monitoring or idle timeout. No cleanup responsibility on Claude unless explicitly asked.

### Trigger Phrases

"show me the spec", "open the plan in the browser", "let me review that", "preview this doc", `/spec-display <path>`
