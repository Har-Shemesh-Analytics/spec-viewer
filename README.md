# spec-viewer

A Claude Code skill that opens markdown files in the browser with live reload. Built for reviewing specs, plans, and design documents during Claude Code sessions.

## Features

- Renders markdown with syntax-highlighted code blocks
- Table-of-contents sidebar with active-section highlight
- Live reload — edits to the file appear instantly in the browser
- Light/dark theme toggle (defaults to system preference)
- Zero dependencies — just Node.js stdlib + CDN-loaded libraries
- Auto-cleanup via parent process monitoring and idle timeout

## Install

Clone the repo and symlink into your Claude Code skills directory:

```bash
git clone <repo-url> spec-viewerer
ln -sf "$(pwd)/spec-viewerer/spec-viewer" ~/.claude/skills/spec-viewer
```

The skill is available immediately in all Claude Code sessions.

## Usage

In a Claude Code session, ask Claude to show you a file:

- "show me the spec"
- "open the plan in the browser"
- "preview docs/design.md"

Or invoke directly: `/spec-viewer <path>`

To stop: "stop the spec viewer" or "kill the preview server"

## Manual Usage

```bash
# Start
spec-viewer/scripts/start-server.sh /path/to/file.md
# => {"type":"server-started","port":52341,"pid":1234,"url":"http://127.0.0.1:52341","file":"/path/to/file.md"}

# Stop
spec-viewer/scripts/stop-server.sh <port>
# => {"status":"stopped"}
```

## Requirements

- Node.js (bundled with Claude Code)
- macOS or Linux
