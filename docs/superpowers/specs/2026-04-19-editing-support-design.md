# Editing Support — Design

Date: 2026-04-19

## Goal

Let the user fix a spec without leaving the viewer. Today the viewer is read-only: spot a typo, switch to an editor, save, switch back. The friction discourages small fixes. This change makes any block click-to-edit, with the change written back to the underlying file.

The use case is **quick in-place fixes** — typos, small wording tweaks, fixing a wrong reference while reading. Not heavy revision work.

## Scope

In scope:

- Edit any top-level markdown block in place (paragraph, heading, list as a unit, code block, blockquote, table).
- Save the change atomically back to the watched file.
- Don't fight the file watcher when we cause the change ourselves.

Not in scope:

- WYSIWYG editing of rendered HTML.
- Per-list-item editing (whole list edits as one block).
- Conflict detection or merge UI when an external editor changes the file mid-edit.
- Multi-user / multi-tab coordination.
- Undo history beyond the browser's native textarea undo.

## Decisions

### What "click to edit" looks like

Hover any block → a small edit icon appears in the right margin. Click the icon → that block swaps to a textarea pre-filled with the block's raw markdown, plus a Save and Cancel button row.

Clicking the block itself (or any text inside it) does nothing edit-related — links and selections behave normally. Only the icon enters edit mode. This keeps misclicks from hijacking reading flow.

### Save and cancel triggers

Commit (saves and closes the editor): **Cmd+Enter**, click outside the editor, or click the **Save** button.

Cancel (closes the editor without writing): **Esc** or click the **Cancel** button.

Click-outside-to-save matches the "I noticed a typo, fixed it, kept reading" flow. Buttons make the actions discoverable for first-time use. Keystrokes are the power-user path.

"Click outside" means a click whose target is not inside the editor container — the textarea, the Save button, and the Cancel button all count as inside. The blur-saves handler must reject focus transitions to either button (otherwise clicking Cancel would race a blur-saves and write the change anyway). The simplest implementation is a document-level click handler that checks `event.target.closest('.block-editor')`; the textarea's `blur` event is not the right hook for this.

The ToC drawer already has a global Esc handler (`server.cjs:560`) that closes the drawer when it's open. The editor's Esc handler must run first when an editor is open and `stopPropagation()` so a single Esc cancels the edit without also closing the drawer. If no editor is open, Esc behaves as today.

### Concurrency

Single-editor assumption. If the file changes externally while you have an editor open, the broadcast reload wins and your draft is lost. Documented limitation. No conflict detection, no warning, no merge UI. This is YAGNI: the user is the only person editing their own specs locally; collisions are rare enough not to justify the UI surface.

### Block boundaries

Every top-level markdown block (whatever `marked.lexer` returns as a top-level token) is one editable unit. The textarea contains that block's raw markdown source — the exact substring of the file that produced this block. Lists edit as one whole list; code blocks edit as a whole fenced block; tables edit as raw markdown table syntax.

## Architecture

The change is small. One new HTTP route on the server, one suppression flag in the watcher path, and a rewrite of the client-side render call to render block-by-block instead of one HTML blob.

### Components

**Server (`server.cjs`):**

- New route: `PUT /content`
  - Body: UTF-8 text, the new full file contents.
  - Cap on `Content-Length`: 5 MB. Larger → 400.
  - Empty body → 400.
  - Sets `suppressWatchUntil = Date.now() + 1500` *before* writing. The window is generous on purpose: the watcher debounces broadcasts by 200ms, so the soonest a self-triggered broadcast can fire is ~200ms after the write event, and a slow fsync on a large file can push that further. 1500ms is well clear of plausible delays without being long enough to noticeably suppress a real concurrent external edit.
  - Atomic write: write `<file>.tmp` then rename onto the target.
  - On success: respond `{status:"ok"}` with 200.
  - On write error: respond `{status:"error", message}` with 500. Do not set the suppress flag if the write didn't happen.
- Watcher broadcast path: wrap the existing broadcast call with `if (Date.now() < suppressWatchUntil) return;`.

**Client (inlined into `buildHtml`):**

- `renderBlocks(source)` replaces today's `marked.parse(source)` call. It runs `tokens = marked.lexer(source)` once, then for each top-level token renders `marked.parser([token])` into a wrapper `<div class="block" data-block-index="i">`. The `tokens` array is held in module scope for later edits.
- CSS-only hover affordance: `.block { position: relative; }` and `.block:hover .edit-icon { visibility: visible; }`. The `.edit-icon` is an absolutely-positioned button in the right margin of each block.
- `enterEdit(i)`:
  - Replace block N's children with a `<textarea>` pre-filled with `tokens[i].raw`, plus a button row `<button>Save</button> <button>Cancel</button>`.
  - Auto-size the textarea to its content and resize on input.
  - Wire keystrokes: Cmd+Enter → `commitEdit(i)`, Esc → `cancelEdit(i)`. Wire blur outside the editor → `commitEdit(i)`. Wire button clicks accordingly.
  - Focus the textarea.
- `commitEdit(i)`:
  - `tokens[i].raw = textarea.value`.
  - `newSource = tokens.map(t => t.raw).join('')` — this reconstructs the file byte-for-byte because `marked.lexer` preserves whitespace in `.raw`.
  - PUT `newSource` to `/content`.
  - On 200: capture scroll position, call `renderBlocks(newSource)`, restore scroll.
  - On error: leave the editor open with the user's text intact, show the error message inline below the textarea.
- `cancelEdit(i)`:
  - Re-render block N from the unchanged `tokens[i]` (via `marked.parser([tokens[i]])`) and swap it back. No server round-trip.

### What does not change

- WebSocket protocol — still `{type:'update'}` broadcasts; only the suppression of self-triggered ones is new.
- File watching mechanism — still `fs.watch` on the parent directory with the 200ms debounce.
- ToC sidebar — still built from `#content h1, h2, h3` after every render. Picks up structural changes for free on the post-save re-render.
- Lifecycle (PID files, idle timeout, owner-died check) — untouched.
- `slug.cjs`, the marked/highlight.js CDN setup, the start/stop scripts — untouched.

## Data flow

**Save:**

1. User clicks the edit icon for block N → `enterEdit(N)` swaps it for a textarea + buttons.
2. User edits.
3. User commits (Cmd+Enter, click outside, or click Save).
4. Browser sets `tokens[N].raw = textarea.value`, computes `newSource`, sends `PUT /content`.
5. Server sets `suppressWatchUntil`, atomically writes the file, responds 200.
6. Browser receives 200, re-renders from `newSource`, restores scroll.
7. `fs.watch` fires from the server's own write a few ms later. Broadcast checks `suppressWatchUntil`, skips. No phantom reload.

**External change, no edit in progress:**

1. `fs.watch` fires.
2. `Date.now() < suppressWatchUntil` is false → broadcast `{type:'update'}`.
3. Browser re-fetches `/content` and re-renders. Identical to today.

**External change during an active edit:**

1. Watcher fires, broadcast goes out.
2. Browser receives `{type:'update'}` → re-fetches and re-renders. Editor disappears with the user's draft.
3. Documented limitation. No detection, no warning.

**Cancel:**

- `cancelEdit(N)` rebuilds just block N from the unchanged `tokens[N]` and swaps it back. No server round-trip.

## Error handling

- **Server: write failure** (disk full, permission denied, ENOENT on parent) — 500 with `{status:"error", message}`. Suppress flag not set. Browser keeps editor open with the user's text and shows the message inline.
- **Server: invalid request** (no body, body over the size cap) — 400. Same browser handling.
- **Client: `marked.lexer` throws on the user's edited markdown** — possible for malformed code fences. Catch, keep editor open, show inline error.
- **Client: PUT fails network-side** (server died, fetch rejected) — keep editor open, show inline error.
- **Client: WS update arrives mid-edit** — re-render and lose the draft. Per the YAGNI decision.
- **Server: file watcher error** — already handled by `pollUntilExists`. Unchanged.

## Testing

Following the existing convention — standalone Node/shell scripts under `spec-viewer/scripts/`, no test runner.

New tests:

- `test-content-write.cjs` — start server pointed at a temp file. PUT `/content` with new bytes; assert the file on disk matches exactly. Then test bad inputs: empty body → 400; body over the 5 MB cap → 400; PUT after the file has been deleted → 500 with a sane message.
- `test-lex-roundtrip.cjs` — load a realistic spec file (one of the existing specs in this repo works), run `marked.lexer(source)` on it, join `tokens.map(t => t.raw)`, and assert the result equals the original byte-for-byte. This is the load-bearing assumption behind the whole-file PUT model — if it ever breaks (a `marked` upgrade, a token type that drops trailing whitespace), edits to one block would silently mutate other blocks. The test protects the assumption.
- `test-self-write-suppression.cjs` — start server, connect a WS client, PUT `/content`, listen for messages for ~500ms; assert no `{type:'update'}` arrived. Then `fs.writeFile` directly (simulating an external editor); assert exactly one `{type:'update'}` arrives.

Extended:

- `test-toc-shell.cjs` — assert the served HTML includes the new edit-icon CSS rules, the `data-block-index` markers in the JS, and the `enterEdit` / `commitEdit` / `cancelEdit` function names.

Manual verification (documented here, not automated — there's no browser test runner in this project):

- Open a real spec, click an edit icon on a paragraph, fix a typo, hit Cmd+Enter — verify the file on disk updated and the ToC rebuilt cleanly.
- Same for a heading (verify ToC updates).
- Same for a list (verify whole-list edit works).
- Same for a code block (verify syntax highlighting returns after save).
- Verify Esc cancels without writing.
- Verify click-outside saves.
- Verify the Save and Cancel buttons.
- Verify external `echo >> file.md` reloads the page when no edit is active.
- Verify the documented limitation: open a paragraph for edit, externally modify the file, confirm the draft is lost on reload.

## Documented limitations

- Single-editor assumption. External changes during an active edit drop the draft.
- Whole-list edits only. No per-list-item editing.
- No undo beyond the textarea's native browser undo (Cmd+Z within the open editor).
- The save button row and edit icon add a small amount of inline JavaScript to the HTML shell. The shell stays a single template literal; no build step.

## Out of scope (deliberately deferred)

- Conflict detection or merge UI.
- Per-list-item editing.
- WYSIWYG.
- Multi-tab / multi-client coordination.
- A history pane or undo stack across edits.
- Authentication / authorization on the write endpoint. The server already binds to `127.0.0.1` only and is short-lived; same trust boundary as today.
