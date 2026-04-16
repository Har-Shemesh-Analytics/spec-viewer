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
