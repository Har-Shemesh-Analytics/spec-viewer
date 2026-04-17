# Table-of-Contents Sidebar — Design Document

## Purpose

Add a left-side navigation pane to the spec-viewer that lists every heading in the current document. The pane lets the reader:

- Jump to any section with a click.
- See the overall structure of the document at a glance.
- Know where they are while scrolling (live active-section highlight).

Scope is limited to the viewer's own rendering — no change to the markdown source, no change to how the server serves content.

## Scope

- **Heading depth:** h1–h4.
- **Tree shape:** flat, always expanded. No collapsible nodes in v1.
- **Layout:** sidebar on the left, content column stays centered at its current 960px reading width.
- **Responsive:** sidebar auto-hides below 1200px viewport width; a `☰ Contents` button in the header opens it as an overlay drawer.
- **Active tracking:** single `IntersectionObserver`, updated on live-reload.
- **Preference persistence:** none. No "remember collapsed" state, no user toggle at wide widths.
- **Print:** sidebar hidden in print media.

## Non-goals

- Collapsible tree nodes, manual expand/collapse controls.
- A search box over the ToC.
- Remembering sidebar state across reloads.
- Server-side ToC generation.
- Automated browser tests (Playwright/Puppeteer).

## Architecture

The ToC is built entirely in the browser. The server is unchanged. All new code lives in the inlined `<style>` and `<script>` blocks of the HTML shell returned by `buildHtml()` in `spec-viewer/scripts/server.cjs`, plus one new file `spec-viewer/scripts/slug.cjs`.

### Page structure

```
<body>
  <aside id="toc"> … </aside>          ← fixed, left edge, full viewport height
  <div id="shell">                     ← existing; unchanged max-width: 960px; margin: 0 auto
    <header>
      <h1>filename</h1>
      <div class="header-controls">
        <button id="toc-toggle">☰ Contents</button>  ← new; visible only below breakpoint
        <button id="theme-toggle">…</button>
        <span id="status">…</span>
      </div>
    </header>
    <div id="content">…</div>
  </div>
  <div id="toc-backdrop"></div>        ← new; visible only when drawer open on narrow viewports
</body>
```

`#shell` keeps its existing `max-width: 960px; margin: 0 auto` so the content stays centered regardless of the sidebar. On wide monitors the sidebar lives in the left margin.

### ToC generation

Runs after every markdown render (both on initial load and on every live-reload), inside `loadContent()`:

1. Parse markdown and insert into `#content` (existing behavior).
2. `querySelectorAll('#content h1, #content h2, #content h3, #content h4')`.
3. For each heading:
   - Compute a slug from `heading.textContent` via the shared slugifier (see below).
   - De-dupe by appending `-2`, `-3`, etc. when a slug is already used in this render pass.
   - Assign `heading.id = slug`.
4. Build a `<ul>` where each `<li>` has a class `toc-h1` / `toc-h2` / `toc-h3` / `toc-h4` for indentation and an `<a href="#slug">` with the heading's plain-text label.
5. Replace the contents of `#toc`.
6. Rebuild the `IntersectionObserver` (see Interaction below).

Edge case: if the document has no headings, render a muted "No sections" placeholder and skip observer setup.

### Slugifier (`scripts/slug.cjs`)

Single pure function, no dependencies:

- Lowercase.
- Replace every run of non-alphanumeric characters with a single `-`.
- Trim leading/trailing `-`.
- Fallback to `"section"` if the result is empty (e.g., a heading that was all punctuation).

The file is `require`-able from Node (for tests) and its source is read by `buildHtml()` and inlined into the HTML shell as a string so the browser gets the same implementation without a bundler.

### Interaction

**Click to scroll.** Plain `<a href="#slug">` anchors, plus `html { scroll-behavior: smooth }`. Browser handles the scroll.

**Active-section tracking.** One `IntersectionObserver`:

- Observes all h1–h4 nodes in `#content`.
- `rootMargin: "0px 0px -70% 0px"` — a heading counts as "active" when it reaches roughly the top third of the viewport, not when it enters the bottom.
- Callback: track all currently-intersecting headings; pick the last one in document order; set `.active` on the matching ToC `<li>`.
- Rebuilt inside `loadContent()` after every render (headings are replaced).

**Drawer behavior (below 1200px).**

- `#toc-toggle` toggles an `open` class on `#toc` (and `#toc-backdrop`).
- `#toc` has a CSS transform that slides it off-screen to the left by default; `.open` translates it back into view.
- The backdrop is a fixed-position semi-transparent overlay covering the content. Clicking it closes the drawer.
- Clicking any link inside the drawer closes it before the browser scrolls.
- `Esc` closes it.

### Layout and responsive rules

```
@media (min-width: 1200px) {
  #toc { position: fixed; top: 0; left: 0; width: 240px; height: 100vh;
         overflow-y: auto; border-right: 1px solid var(--border); }
  #toc-toggle, #toc-backdrop { display: none; }
}

@media (max-width: 1199px) {
  #toc { position: fixed; top: 0; left: 0; width: 260px; height: 100vh;
         overflow-y: auto; transform: translateX(-100%); transition: transform .2s;
         background: var(--bg); border-right: 1px solid var(--border); z-index: 2; }
  #toc.open { transform: translateX(0); }
  #toc-backdrop { position: fixed; inset: 0; background: rgba(0,0,0,0.3);
                  opacity: 0; pointer-events: none; transition: opacity .2s; z-index: 1; }
  #toc-backdrop.open { opacity: 1; pointer-events: auto; }
  #toc-toggle { display: inline-block; }
}

@media print {
  #toc, #toc-toggle, #toc-backdrop { display: none; }
}
```

### Styling

Uses the existing CSS variables (`--bg`, `--text-secondary`, `--text-muted`, `--border`, `--link`, `--heading-font`, `--body-font`). No new variables.

- ToC font: existing body font, `font-size: 0.7em` relative to the 24px body (≈17px).
- Indentation by level: h1 flush left, h2 +12px, h3 +24px, h4 +36px. h1 bold; h2–h4 regular weight.
- Active item: left border 2px in `--link`, bold text, no background fill.
- Hover: faint background using the existing `--code-bg` color.
- Top label above the list: small uppercase "On this page" in `--text-muted`.

## Testing

Follows the existing `test-*.cjs` script pattern — no test framework, no new dependencies.

### `test-slug.cjs`

Pure-function unit tests for the slugifier:

- `"Purpose"` → `"purpose"`.
- `"3.2 Heading-to-content mapping"` → `"3-2-heading-to-content-mapping"`.
- `"Heading with `inline code`"` → `"heading-with-inline-code"` (after `textContent` strips tags in the browser; the Node test passes the pre-stripped string, matching what the browser will pass).
- Duplicate handling: caller appends `-2`, `-3` — test the caller-side loop with a fixture of repeated slugs.
- Empty / all-punctuation input → `"section"`.

### `test-toc-shell.cjs`

Smoke test that the HTML shell includes the ToC scaffolding:

- Start the server against a tiny fixture markdown file.
- `GET /` and assert the response contains `<aside id="toc">`, `<button id="toc-toggle">`, `<div id="toc-backdrop">`, and the inlined slugifier source.
- `GET /content` still returns the raw markdown unchanged (regression check — the content endpoint must not be affected).

### Manual verification

After the scripted tests pass, open the server against one of the real specs in `docs/superpowers/specs/` and confirm:

- Sidebar renders the full h1–h4 outline of the document.
- Active-section highlight tracks scrolling and updates as the top-of-viewport heading changes.
- Clicking an entry smooth-scrolls to that section.
- Editing the markdown updates both the content and the ToC (live-reload rebuilds both).
- Resizing the window below 1200px hides the sidebar and shows the `☰` button; the drawer opens, closes on link click, closes on backdrop click, closes on `Esc`.
- Theme toggle still works; ToC colors follow the theme.
- Print preview hides the sidebar.

IntersectionObserver behavior is not unit-testable in Node — the manual pass covers it.

## Open questions

None at this stage. Remaining decisions (exact indent pixels, exact font size, exact active-color treatment) are fine-tuning and will be settled during implementation by looking at the rendered result.
