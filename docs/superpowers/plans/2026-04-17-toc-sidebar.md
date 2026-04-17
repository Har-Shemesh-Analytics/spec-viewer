# ToC Sidebar Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a left-side ToC pane to spec-viewer that lists h1–h3, highlights the current section, and auto-hides into a drawer below 1200px width.

**Architecture:** Client-side generation. After `marked.parse()` renders the markdown into `#content`, a small JS routine walks the headings, slugifies the text (via a shared pure function inlined from `slug.cjs`), assigns IDs, builds an anchor list, and sets up an `IntersectionObserver` for active tracking. Server code only changes to inject the scaffolding into the HTML shell.

**Tech Stack:** Node.js stdlib only (unchanged). Inline CSS + vanilla JS in the HTML shell returned by `buildHtml()`. No new npm dependencies.

**Spec reference:** `docs/superpowers/specs/2026-04-17-toc-sidebar-design.md`

---

## File Structure

Files created or modified by this plan:

| File | Action | Responsibility |
|------|--------|----------------|
| `spec-viewer/scripts/slug.cjs` | Create | Pure slugifier. `module.exports = slugify`. Also inlined into the browser via `fs.readFileSync`. |
| `spec-viewer/scripts/test-slug.cjs` | Create | Unit tests for the slugifier. |
| `spec-viewer/scripts/test-toc-shell.cjs` | Create | Smoke test asserting the HTML shell contains the ToC scaffolding (aside, toggle button, backdrop, slugifier source, observer setup, CSS breakpoints). |
| `spec-viewer/scripts/server.cjs` | Modify | Load `slug.cjs` source at module init, strip its `module.exports` line, and inline into the HTML shell. Add `<aside id="toc">`, `#toc-toggle`, `#toc-backdrop` markup. Add CSS for wide/narrow/print. Add client-side JS: `buildToc()`, observer setup, drawer interactions. |
| `README.md` | Modify (end of plan only if needed) | Mention ToC feature in the Features list. |

---

## Task 1: Slugifier with TDD

Pure function. Unit-testable with no server. Establishes the shared ID generator used both in Node (tests) and in the browser (inlined).

**Files:**
- Create: `spec-viewer/scripts/test-slug.cjs`
- Create: `spec-viewer/scripts/slug.cjs`

- [ ] **Step 1: Write the failing test**

Create `spec-viewer/scripts/test-slug.cjs`:

```js
const assert = require('assert');
const slugify = require('./slug.cjs');

assert.strictEqual(slugify('Purpose'), 'purpose');
assert.strictEqual(slugify('3.2 Heading-to-content mapping'), '3-2-heading-to-content-mapping');
assert.strictEqual(slugify('Hello, World!'), 'hello-world');
assert.strictEqual(slugify('  leading and trailing  '), 'leading-and-trailing');
assert.strictEqual(slugify('multiple   spaces'), 'multiple-spaces');
assert.strictEqual(slugify('---punctuation---'), 'punctuation');
assert.strictEqual(slugify(''), 'section');
assert.strictEqual(slugify('!!!'), 'section');
assert.strictEqual(slugify('café'), 'caf');
assert.strictEqual(slugify(42), '42');

console.log('All slug tests passed');
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node spec-viewer/scripts/test-slug.cjs`
Expected: `Error: Cannot find module './slug.cjs'`

- [ ] **Step 3: Write the minimal implementation**

Create `spec-viewer/scripts/slug.cjs`:

```js
// slugify(text) -> string. Caller must pass plain text; this does not strip HTML.
function slugify(text) {
  const slug = String(text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'section';
}

module.exports = slugify;
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `node spec-viewer/scripts/test-slug.cjs`
Expected: `All slug tests passed`

- [ ] **Step 5: Commit**

```bash
git add spec-viewer/scripts/slug.cjs spec-viewer/scripts/test-slug.cjs
git commit -m "feat: add pure slugifier for ToC anchor IDs"
```

---

## Task 2: Inline the slugifier + sidebar scaffolding

Add the HTML shell structure (sidebar, toggle button, backdrop) and inline the slugifier source into the client script block. Smoke-tested via string inclusion in the rendered shell.

**Files:**
- Create: `spec-viewer/scripts/test-toc-shell.cjs`
- Modify: `spec-viewer/scripts/server.cjs` (imports + `buildHtml`)

- [ ] **Step 1: Write the failing test**

Create `spec-viewer/scripts/test-toc-shell.cjs`:

```js
const http = require('http');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const os = require('os');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-display-test-'));
const testFile = path.join(testDir, 'test.md');
fs.writeFileSync(testFile, '# Hello');

process.env.SPEC_DISPLAY_FILE = testFile;
process.env.SPEC_DISPLAY_HOST = '127.0.0.1';
process.env.SPEC_DISPLAY_PORT = '0';

const { startServer } = require('./server.cjs');

function fetch(port, urlPath) {
  return new Promise((resolve, reject) => {
    http.get(`http://127.0.0.1:${port}${urlPath}`, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => resolve({ status: res.statusCode, body: data }));
    }).on('error', reject);
  });
}

async function runTests() {
  const server = await startServer();
  const port = server.address().port;
  try {
    const index = await fetch(port, '/');
    assert.strictEqual(index.status, 200);

    assert(index.body.includes('<aside id="toc"'), 'shell must contain <aside id="toc">');
    assert(index.body.includes('id="toc-toggle"'), 'shell must contain #toc-toggle button');
    assert(index.body.includes('id="toc-backdrop"'), 'shell must contain #toc-backdrop');

    assert(index.body.includes('function slugify'), 'shell must inline the slugify function');
    assert(!index.body.includes('module.exports'), 'shell must not leak module.exports into the browser');

    const content = await fetch(port, '/content');
    assert.strictEqual(content.body, '# Hello');

    console.log('All ToC shell tests passed');
  } finally {
    server.close();
    fs.rmSync(testDir, { recursive: true });
  }
}

runTests().catch(err => { console.error(err); process.exit(1); });
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node spec-viewer/scripts/test-toc-shell.cjs`
Expected: `AssertionError: shell must contain <aside id="toc">`

- [ ] **Step 3: Inline the slugifier source in `server.cjs`**

Edit `spec-viewer/scripts/server.cjs`. Near the top, after the existing `require` block, add:

```js
const SLUG_SOURCE = fs.readFileSync(path.join(__dirname, 'slug.cjs'), 'utf8')
  .replace(/^module\.exports\s*=.*$/m, '');
```

- [ ] **Step 4: Add sidebar markup to `buildHtml`**

Locate the `<body>` section inside `buildHtml` (currently `spec-viewer/scripts/server.cjs:254-264`). Replace with:

```html
<body>
  <aside id="toc" aria-label="Table of contents">
    <div class="toc-label">On this page</div>
    <ul id="toc-list"></ul>
  </aside>
  <div id="toc-backdrop"></div>
  <div id="shell">
    <header>
      <h1>${displayName}</h1>
      <div class="header-controls">
        <button id="toc-toggle" title="Toggle contents" aria-label="Toggle contents">☰</button>
        <button id="theme-toggle" title="Toggle theme" aria-label="Toggle theme"></button>
        <span id="status">live</span>
      </div>
    </header>
    <div id="content"></div>
  </div>
```

- [ ] **Step 5: Inline the slugifier inside the client script**

In `buildHtml`, find the opening script tag (the one that contains `var HLJS_LIGHT = ...`). Immediately after the opening script line, insert the SLUG_SOURCE template expression so the browser sees `function slugify(...)` at the top of the script:

```
<script>
    ${SLUG_SOURCE}
    var HLJS_LIGHT = ...
```

- [ ] **Step 6: Run the test to verify it passes**

Run: `node spec-viewer/scripts/test-toc-shell.cjs`
Expected: `All ToC shell tests passed`

- [ ] **Step 7: Run existing tests to verify no regressions**

Run each of:

```bash
node spec-viewer/scripts/test-server.cjs
node spec-viewer/scripts/test-file-watch.cjs
node spec-viewer/scripts/test-websocket.cjs
node spec-viewer/scripts/test-lifecycle.cjs
node spec-viewer/scripts/test-browser-open.cjs
```

Expected: each prints its "All X tests passed" line.

- [ ] **Step 8: Commit**

```bash
git add spec-viewer/scripts/server.cjs spec-viewer/scripts/test-toc-shell.cjs
git commit -m "feat: add ToC sidebar scaffolding and inline slugifier"
```

---

## Task 3: CSS for sidebar layout

Add media-queried CSS for the wide (≥1200px) layout, the narrow-viewport drawer, and print.

**Files:**
- Modify: `spec-viewer/scripts/test-toc-shell.cjs` (add CSS-presence assertions)
- Modify: `spec-viewer/scripts/server.cjs` (extend `<style>` in `buildHtml`)

- [ ] **Step 1: Extend the failing test**

Append these assertions inside `runTests()` in `test-toc-shell.cjs`, after the existing shell-markup assertions:

```js
    assert(index.body.includes('@media (min-width: 1200px)'), 'shell must have wide-viewport media query');
    assert(index.body.includes('@media (max-width: 1199px)'), 'shell must have narrow-viewport media query');
    assert(index.body.includes('@media print'), 'shell must hide sidebar in print');
    assert(index.body.includes('translateX(-100%)'), 'shell must slide drawer off-screen by default on narrow viewports');
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node spec-viewer/scripts/test-toc-shell.cjs`
Expected: `AssertionError: shell must have wide-viewport media query`

- [ ] **Step 3: Add the CSS**

In `buildHtml`, inside the `<style>` block, after the existing `#content img { ... }` rule (around `spec-viewer/scripts/server.cjs:251`), append:

```css
#toc {
  font-family: var(--body-font);
  background: var(--bg);
  color: var(--text-secondary);
  overflow-y: auto;
  border-right: 1px solid var(--border);
  z-index: 2;
}
#toc .toc-label {
  font-size: 0.55em;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--text-muted);
  padding: 1.5rem 1.2rem 0.75rem;
}
#toc ul { list-style: none; padding: 0 0 2rem; margin: 0; }
#toc li { margin: 0; }
#toc a {
  display: block;
  padding: 0.15em 1.2rem;
  font-size: 0.7em;
  line-height: 1.5;
  color: var(--text-secondary);
  text-decoration: none;
  border-left: 2px solid transparent;
  transition: background 0.15s, color 0.15s, border-color 0.15s;
}
#toc a:hover { background: var(--code-bg); color: var(--text); }
#toc li.active > a {
  color: var(--link);
  border-left-color: var(--link);
  font-weight: 600;
}
#toc li.toc-h1 > a { font-weight: 600; color: var(--text); padding-left: 1.2rem; }
#toc li.toc-h2 > a { padding-left: calc(1.2rem + 12px); }
#toc li.toc-h3 > a { padding-left: calc(1.2rem + 24px); color: var(--text-muted); }
#toc .toc-empty { padding: 0 1.2rem; font-size: 0.7em; color: var(--text-muted); font-style: italic; }

#toc-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(0,0,0,0.3);
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.2s;
  z-index: 1;
}
#toc-backdrop.open { opacity: 1; pointer-events: auto; }

#toc-toggle {
  background: none;
  border: none;
  cursor: pointer;
  font-size: 1.1rem;
  padding: 4px;
  color: var(--toggle-text);
  line-height: 1;
}
#toc-toggle:hover { color: var(--text); }

html { scroll-behavior: smooth; }

@media (min-width: 1200px) {
  #toc {
    position: fixed;
    top: 0;
    left: 0;
    width: 240px;
    height: 100vh;
  }
  #toc-toggle { display: none; }
  #toc-backdrop { display: none; }
}

@media (max-width: 1199px) {
  #toc {
    position: fixed;
    top: 0;
    left: 0;
    width: 260px;
    height: 100vh;
    transform: translateX(-100%);
    transition: transform 0.2s;
  }
  #toc.open { transform: translateX(0); }
}

@media print {
  #toc, #toc-toggle, #toc-backdrop { display: none; }
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `node spec-viewer/scripts/test-toc-shell.cjs`
Expected: `All ToC shell tests passed`

- [ ] **Step 5: Commit**

```bash
git add spec-viewer/scripts/server.cjs spec-viewer/scripts/test-toc-shell.cjs
git commit -m "feat: add ToC sidebar CSS with responsive breakpoints"
```

---

## Task 4: Client-side ToC generation

Build the `<ul>` from rendered headings every time `loadContent()` runs. Uses safe DOM methods (`createElement`, `textContent`, `appendChild`) — no innerHTML. Handles duplicate slugs and the empty-document case.

**Files:**
- Modify: `spec-viewer/scripts/test-toc-shell.cjs` (add marker assertion)
- Modify: `spec-viewer/scripts/server.cjs` (extend the inlined client script)

- [ ] **Step 1: Extend the failing test**

Append to `runTests()` in `test-toc-shell.cjs`:

```js
    assert(index.body.includes('function buildToc'), 'shell must include buildToc function');
    assert(index.body.includes("querySelectorAll('#content h1, #content h2, #content h3')"),
           'buildToc must walk h1-h3');
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node spec-viewer/scripts/test-toc-shell.cjs`
Expected: `AssertionError: shell must include buildToc function`

- [ ] **Step 3: Add `buildToc` to the inlined client script**

In `buildHtml`, inside the client script block, after the existing `function loadContent() { ... }` definition, add:

```js
    function buildToc() {
      var list = document.getElementById('toc-list');
      while (list.firstChild) list.removeChild(list.firstChild);
      var headings = document.querySelectorAll('#content h1, #content h2, #content h3');
      if (headings.length === 0) {
        var empty = document.createElement('li');
        empty.className = 'toc-empty';
        empty.textContent = 'No sections';
        list.appendChild(empty);
        return [];
      }
      var seen = Object.create(null);
      var items = [];
      headings.forEach(function(h) {
        var text = h.textContent.trim();
        var base = slugify(text);
        var slug = base;
        var n = 2;
        while (seen[slug]) { slug = base + '-' + n; n++; }
        seen[slug] = true;
        h.id = slug;
        var li = document.createElement('li');
        li.className = 'toc-' + h.tagName.toLowerCase();
        li.dataset.slug = slug;
        var a = document.createElement('a');
        a.href = '#' + slug;
        a.textContent = text;
        li.appendChild(a);
        list.appendChild(li);
        items.push({ heading: h, li: li });
      });
      return items;
    }
```

- [ ] **Step 4: Call `buildToc()` after rendering**

In the existing `loadContent` function, change:

```js
    function loadContent() {
      fetch('/content')
        .then(function(r) { return r.text(); })
        .then(function(md) {
          document.getElementById('content').innerHTML = marked.parse(md);
        })
        .catch(console.error);
    }
```

to:

```js
    function loadContent() {
      fetch('/content')
        .then(function(r) { return r.text(); })
        .then(function(md) {
          document.getElementById('content').innerHTML = marked.parse(md);
          buildToc();
        })
        .catch(console.error);
    }
```

(The `innerHTML = marked.parse(md)` line is pre-existing and is left unchanged.)

- [ ] **Step 5: Run the test to verify it passes**

Run: `node spec-viewer/scripts/test-toc-shell.cjs`
Expected: `All ToC shell tests passed`

- [ ] **Step 6: Commit**

```bash
git add spec-viewer/scripts/server.cjs spec-viewer/scripts/test-toc-shell.cjs
git commit -m "feat: build ToC list from rendered headings client-side"
```

---

## Task 5: Active-section tracking with IntersectionObserver

One observer watching all h1–h3. Rebuilt on every render. Updates `.active` class on the matching `<li>`.

**Files:**
- Modify: `spec-viewer/scripts/test-toc-shell.cjs` (assertion)
- Modify: `spec-viewer/scripts/server.cjs` (extend inlined client script)

- [ ] **Step 1: Extend the failing test**

Append to `runTests()` in `test-toc-shell.cjs`:

```js
    assert(index.body.includes('IntersectionObserver'), 'shell must use IntersectionObserver');
    assert(index.body.includes('0px 0px -70% 0px'), 'shell must bias observer toward top of viewport');
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node spec-viewer/scripts/test-toc-shell.cjs`
Expected: `AssertionError: shell must use IntersectionObserver`

- [ ] **Step 3: Add observer setup**

In the inlined client script, add module-level variables near the top (just after the inlined `slugify` function):

```js
    var tocObserver = null;
    var tocItems = [];
```

Then add this function after `buildToc`:

```js
    function setupObserver(items) {
      if (tocObserver) tocObserver.disconnect();
      tocItems = items;
      if (items.length === 0) return;
      tocObserver = new IntersectionObserver(function(entries) {
        entries.forEach(function(entry) {
          entry.target.__inView = entry.isIntersecting;
        });
        var active = null;
        for (var i = 0; i < items.length; i++) {
          if (items[i].heading.__inView) active = items[i];
        }
        if (!active) {
          var scrollY = window.scrollY;
          for (var j = 0; j < items.length; j++) {
            if (items[j].heading.offsetTop <= scrollY + 100) active = items[j];
          }
        }
        tocItems.forEach(function(it) { it.li.classList.remove('active'); });
        if (active) active.li.classList.add('active');
      }, { rootMargin: '0px 0px -70% 0px', threshold: 0 });
      items.forEach(function(it) { tocObserver.observe(it.heading); });
    }
```

Update `loadContent` so the observer is rebuilt on each render:

```js
    function loadContent() {
      fetch('/content')
        .then(function(r) { return r.text(); })
        .then(function(md) {
          document.getElementById('content').innerHTML = marked.parse(md);
          var items = buildToc();
          setupObserver(items);
        })
        .catch(console.error);
    }
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `node spec-viewer/scripts/test-toc-shell.cjs`
Expected: `All ToC shell tests passed`

- [ ] **Step 5: Commit**

```bash
git add spec-viewer/scripts/server.cjs spec-viewer/scripts/test-toc-shell.cjs
git commit -m "feat: track active ToC section with IntersectionObserver"
```

---

## Task 6: Drawer interactions

Toggle button, backdrop click, Esc key, close-on-link-click. Only meaningful below the 1200px breakpoint, but the handlers are attached unconditionally (cheap and idempotent).

**Files:**
- Modify: `spec-viewer/scripts/test-toc-shell.cjs` (assertion)
- Modify: `spec-viewer/scripts/server.cjs` (extend inlined client script)

- [ ] **Step 1: Extend the failing test**

Append to `runTests()` in `test-toc-shell.cjs`:

```js
    assert(index.body.includes("'Escape'") || index.body.includes('"Escape"'),
           'shell must listen for Escape key to close drawer');
    assert(index.body.includes("getElementById('toc-toggle')"),
           'shell must wire the toggle button');
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node spec-viewer/scripts/test-toc-shell.cjs`
Expected: `AssertionError: shell must listen for Escape key to close drawer`

- [ ] **Step 3: Wire the drawer handlers**

In the inlined client script, after the `setupObserver` function, add:

```js
    function closeDrawer() {
      document.getElementById('toc').classList.remove('open');
      document.getElementById('toc-backdrop').classList.remove('open');
    }
    function openDrawer() {
      document.getElementById('toc').classList.add('open');
      document.getElementById('toc-backdrop').classList.add('open');
    }

    document.getElementById('toc-toggle').addEventListener('click', function() {
      var toc = document.getElementById('toc');
      if (toc.classList.contains('open')) closeDrawer(); else openDrawer();
    });
    document.getElementById('toc-backdrop').addEventListener('click', closeDrawer);
    document.addEventListener('keydown', function(e) {
      if (e.key === 'Escape') closeDrawer();
    });
    document.getElementById('toc-list').addEventListener('click', function(e) {
      if (e.target.tagName === 'A') closeDrawer();
    });
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `node spec-viewer/scripts/test-toc-shell.cjs`
Expected: `All ToC shell tests passed`

- [ ] **Step 5: Commit**

```bash
git add spec-viewer/scripts/server.cjs spec-viewer/scripts/test-toc-shell.cjs
git commit -m "feat: wire ToC drawer toggle, backdrop, and Esc"
```

---

## Task 7: Manual verification against a real spec

Automated tests cover HTML shell contents and the slugifier. IntersectionObserver behavior and drawer UX can only be verified in a real browser — follow the spec's manual verification checklist against one of the project's own spec files.

**Files:** none (verification only, plus possible README update)

- [ ] **Step 1: Launch the server against the ToC design spec**

Run:

```bash
spec-viewer/scripts/start-server.sh /Users/harsho/PARA/1_Projects/spec-displayer/docs/superpowers/specs/2026-04-17-toc-sidebar-design.md
```

Expected: JSON output with a URL. Open the URL in a browser.

- [ ] **Step 2: Wide-viewport checks (browser ≥ 1200px)**

- [ ] Sidebar is visible on the left edge, listing every h1–h3 heading of the spec.
- [ ] Content column stays centered at 960px regardless of how wide the window is.
- [ ] Clicking "Open questions" smooth-scrolls the section into view.
- [ ] Scrolling through the doc updates the active highlight; the `.active` item changes as you scroll.
- [ ] Theme toggle still works; ToC colors follow the theme in both light and dark.

- [ ] **Step 3: Narrow-viewport / drawer checks (resize browser below 1200px)**

- [ ] Sidebar disappears.
- [ ] `☰` button appears in the header.
- [ ] Clicking `☰` slides the drawer in from the left with a backdrop over the content.
- [ ] Clicking a link in the drawer closes it and scrolls.
- [ ] Clicking the backdrop closes the drawer.
- [ ] Pressing `Esc` closes the drawer.

- [ ] **Step 4: Live-reload check**

- [ ] With the server still running, edit the spec file (add or rename a heading).
- [ ] Confirm the content updates and the ToC updates to match (new heading appears, renamed heading updates text).

- [ ] **Step 5: Empty / edge-case checks**

- [ ] Point the server at a markdown file with no headings (`printf 'Just a paragraph.\n' > /tmp/empty.md`, restart against it). Confirm the sidebar shows "No sections".
- [ ] Point the server at a markdown file with two headings that slugify to the same thing (e.g., two `## Examples` sections). Confirm both anchors work (second one gets `-2` suffix) and clicking each one scrolls to the right section.

- [ ] **Step 6: Print check**

- [ ] Open the browser's print preview. Confirm sidebar and toggle button are hidden; content prints as a single column.

- [ ] **Step 7: Stop the server**

Run:

```bash
spec-viewer/scripts/stop-server.sh <port>
```

- [ ] **Step 8: Update README if needed**

Open `README.md`. In the Features list, consider adding: `- Table-of-contents sidebar with active-section highlight`. Only add if it makes sense alongside the existing bullets. If the existing README is already comprehensive, skip.

- [ ] **Step 9: Final commit (if README was touched)**

```bash
git add README.md
git commit -m "docs: mention ToC sidebar in README"
```

---

## Verification

All automated tests pass:

```bash
node spec-viewer/scripts/test-slug.cjs
node spec-viewer/scripts/test-toc-shell.cjs
node spec-viewer/scripts/test-server.cjs
node spec-viewer/scripts/test-file-watch.cjs
node spec-viewer/scripts/test-websocket.cjs
node spec-viewer/scripts/test-lifecycle.cjs
node spec-viewer/scripts/test-browser-open.cjs
```

All seven should print their respective "All X tests passed" line.

Manual verification (Task 7) completed with all checkboxes ticked.
