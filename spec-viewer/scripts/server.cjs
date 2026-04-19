const crypto = require('crypto');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const SLUG_SOURCE = fs.readFileSync(path.join(__dirname, 'slug.cjs'), 'utf8')
  .replace(/^module\.exports\s*=.*$/m, '');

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

const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 7654;

function getOpenCommand() {
  return process.platform === 'darwin' ? 'open' : 'xdg-open';
}

function buildHtml(filename) {
  const displayName = path.basename(filename);
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${displayName}</title>
  <link id="hljs-theme" rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.9.0/styles/github.min.css">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap">
  <script src="https://cdn.jsdelivr.net/npm/marked/marked.min.js"><\/script>
  <script src="https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.9.0/highlight.min.js"><\/script>
  <style>
    * {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
      font-variant-numeric: tabular-nums;
    }

    html {
      -webkit-font-smoothing: antialiased;
      -moz-osx-font-smoothing: grayscale;
    }

    :root {
      --bg: #fafaf9;
      --text: #111827;
      --text-secondary: #1f2937;
      --text-muted: #4b5563;
      --heading-font: 'Inter', system-ui, -apple-system, sans-serif;
      --body-font: 'Inter', system-ui, -apple-system, sans-serif;
      --mono-font: 'SFMono-Regular', Consolas, 'Liberation Mono', Menlo, monospace;
      --border: #e5e7eb;
      --code-bg: #f3f4f6;
      --code-border: #d1d5db;
      --code-text: #374151;
      --blockquote-border: #d1d5db;
      --blockquote-text: #4b5563;
      --link: #b45309;
      --status-bg: #ecfdf5;
      --status-text: #059669;
      --status-border: #a7f3d0;
      --status-disconnected-bg: #fef2f2;
      --status-disconnected-text: #dc2626;
      --status-disconnected-border: #fecaca;
      --table-header-bg: #f3f4f6;
      --table-stripe-bg: #fafaf9;
      --toggle-text: #6b7280;
      --toc-active-bg: #f3f4f6;
      --toc-accent: #2563eb;
    }

    [data-theme="dark"] {
      --bg: #0f172a;
      --text: #f8fafc;
      --text-secondary: #e2e8f0;
      --text-muted: #94a3b8;
      --heading-font: 'Inter', system-ui, -apple-system, sans-serif;
      --body-font: 'Inter', system-ui, -apple-system, sans-serif;
      --border: #334155;
      --code-bg: #1e293b;
      --code-border: #334155;
      --code-text: #7dd3fc;
      --blockquote-border: #334155;
      --blockquote-text: #64748b;
      --link: #38bdf8;
      --status-bg: rgba(56,189,248,0.1);
      --status-text: #38bdf8;
      --status-border: rgba(56,189,248,0.2);
      --status-disconnected-bg: rgba(239,68,68,0.1);
      --status-disconnected-text: #f87171;
      --status-disconnected-border: rgba(239,68,68,0.2);
      --table-header-bg: #1e293b;
      --table-stripe-bg: rgba(30,41,59,0.5);
      --toggle-text: #64748b;
      --toc-active-bg: rgba(56,189,248,0.12);
      --toc-accent: #38bdf8;
    }

    body {
      font-family: var(--body-font);
      font-size: 20px;
      line-height: 1.7;
      color: var(--text-secondary);
      background: var(--bg);
      padding: 2.5rem 1.5rem;
      transition: background 0.3s, color 0.3s;
    }
    #shell { max-width: 960px; margin: 0 auto; }
    header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 2.5rem;
      padding-bottom: 1rem;
      border-bottom: 1px solid var(--border);
    }
    header h1 {
      font-family: var(--body-font);
      font-size: 0.85rem;
      font-weight: 400;
      color: var(--text-muted);
      letter-spacing: 0.02em;
    }
    .header-controls {
      display: flex;
      align-items: center;
      gap: 12px;
    }
    #theme-toggle {
      background: none;
      border: none;
      cursor: pointer;
      font-size: 1.1rem;
      padding: 4px;
      color: var(--toggle-text);
      transition: color 0.2s;
      line-height: 1;
    }
    #theme-toggle:hover { color: var(--text); }
    #status {
      font-family: var(--mono-font);
      font-size: 0.7rem;
      padding: 2px 10px;
      border-radius: 12px;
      background: var(--status-bg);
      color: var(--status-text);
      border: 1px solid var(--status-border);
      letter-spacing: 0.03em;
    }
    #status.disconnected {
      background: var(--status-disconnected-bg);
      color: var(--status-disconnected-text);
      border-color: var(--status-disconnected-border);
    }

    #content h1, #content h2, #content h3, #content h4, #content h5, #content h6 {
      font-family: var(--heading-font);
      color: var(--text);
      margin-top: 2rem;
      margin-bottom: 0.75rem;
      line-height: 1.3;
    }
    #content h1 { font-size: 1.85em; font-weight: 700; letter-spacing: -0.01em; border-bottom: 1px solid var(--border); padding-bottom: 0.4rem; }
    #content h2 { font-size: 1.4em; font-weight: 700; letter-spacing: -0.01em; border-bottom: 1px solid var(--border); padding-bottom: 0.3rem; }
    #content h3 { font-size: 1.15em; font-weight: 600; }
    #content h4 { font-size: 1em; font-weight: 600; }
    #content p { margin-bottom: 1.1rem; }
    #content ul, #content ol { margin-bottom: 1.1rem; padding-left: 2rem; }
    #content li { margin-bottom: 0.4rem; }
    #content strong { color: var(--text); }

    #content code {
      background: var(--code-bg);
      padding: 0.2em 0.4em;
      border-radius: 3px;
      font-size: 0.95em;
      font-family: var(--mono-font);
      color: var(--code-text);
    }
    #content pre {
      background: var(--code-bg);
      border: 1px solid var(--code-border);
      border-radius: 6px;
      padding: 1.1rem;
      overflow-x: auto;
      margin-bottom: 1.1rem;
    }
    [data-theme="light"] #content pre {
      border: none;
      border-left: 3px solid var(--code-border);
      border-radius: 0 6px 6px 0;
    }
    #content pre code {
      background: none;
      padding: 0;
      font-size: 0.95em;
      color: var(--code-text);
    }
    #content blockquote {
      border-left: 3px solid var(--blockquote-border);
      padding: 0.5rem 1rem;
      color: var(--blockquote-text);
      margin-bottom: 1.1rem;
      font-style: italic;
      font-size: 1em;
    }
    #content table { border-collapse: collapse; width: 100%; margin-bottom: 1.1rem; }
    #content th, #content td { border: 1px solid var(--border); padding: 8px 14px; }
    #content th { background: var(--table-header-bg); font-weight: 600; color: var(--text); }
    #content tr:nth-child(even) { background: var(--table-stripe-bg); }
    #content a { color: var(--link); text-decoration: none; }
    #content a:hover { text-decoration: underline; }
    #content hr { border: 0; border-top: 1px solid var(--border); margin: 2rem 0; }
    #content img { max-width: 100%; border-radius: 4px; }
    .block { position: relative; }
    .edit-icon {
      position: absolute;
      top: 0;
      right: -1.75rem;
      width: 1.75rem;
      height: 1.75rem;
      border: 1px solid var(--border);
      background: var(--code-bg);
      color: var(--text-muted);
      border-radius: 4px;
      font-size: 0.95rem;
      line-height: 1;
      cursor: pointer;
      opacity: 0;
      transition: opacity 0.12s;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 0;
    }
    .block:hover > .edit-icon,
    .edit-icon:hover {
      opacity: 1;
    }
    .edit-icon:hover { color: var(--text); border-color: var(--text); }
    .block.editing > .edit-icon { display: none; }
    @media (max-width: 1080px) {
      .block { padding-right: 2.5rem; }
      .edit-icon { right: 0.25rem; top: 0.25rem; }
    }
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
      font-family: var(--mono-font);
      font-size: 0.95em;
      line-height: 1.5;
      border: 1px solid var(--border);
      border-radius: 4px;
      background: var(--code-bg);
      color: var(--text);
      resize: vertical;
    }
    .block-editor textarea:focus { outline: 2px solid var(--toc-accent); outline-offset: -1px; }
    .block-editor-actions { display: flex; gap: 0.5rem; align-items: center; }
    .block-editor-actions button {
      padding: 0.35rem 0.85rem;
      border: 1px solid var(--border);
      border-radius: 4px;
      background: var(--code-bg);
      color: var(--text);
      cursor: pointer;
      font: inherit;
    }
    .block-editor-actions button.save { background: var(--toc-accent); color: var(--bg); border-color: transparent; }
    .block-editor-error { color: #c0392b; font-size: 0.9em; flex: 1; }
    #toc {
      font-family: 'Inter', system-ui, -apple-system, sans-serif;
      background: var(--bg);
      color: var(--text-muted);
      overflow-y: auto;
      border-right: 1px solid var(--border);
      z-index: 2;
      scrollbar-width: thin;
      scrollbar-color: var(--border) transparent;
    }
    #toc::-webkit-scrollbar { width: 6px; }
    #toc::-webkit-scrollbar-track { background: transparent; }
    #toc::-webkit-scrollbar-thumb {
      background: var(--border);
      border-radius: 3px;
    }
    #toc::-webkit-scrollbar-thumb:hover { background: var(--text-muted); }
    #toc .toc-label {
      font-size: 0.7em;
      text-transform: uppercase;
      letter-spacing: 0.08em;
      color: var(--text-muted);
      padding: 1.5rem 1rem 0.75rem;
    }
    #toc ul { list-style: none; padding: 0 0 2rem; margin: 0; }
    #toc li { margin: 0; }
    #toc a {
      display: block;
      padding: 0.5rem 1rem;
      font-size: 1.0625rem;
      line-height: 1.6;
      color: var(--text-muted);
      text-decoration: none;
      border-left: 3px solid transparent;
      transition: background 0.15s, color 0.15s, border-color 0.15s;
    }
    #toc a:hover { background: var(--code-bg); color: var(--text); }
    #toc li.toc-h1 {
      border-top: 1px solid var(--border);
      margin-top: 1rem;
      padding-top: 0.5rem;
      margin-bottom: 0.5rem;
    }
    #toc li.toc-h1 > a { font-weight: 600; color: var(--text); padding-left: 1rem; }
    #toc li.toc-h2 > a { font-weight: 400; color: var(--text-muted); padding-left: calc(1rem + 12px); }
    #toc li.toc-h3 > a { font-weight: 400; color: var(--text-muted); padding-left: calc(1rem + 24px); }
    #toc > ul > li:first-child { margin-top: 0; border-top: none; padding-top: 0; }
    #toc li.active > a,
    #toc li.active.toc-h1 > a,
    #toc li.active.toc-h2 > a,
    #toc li.active.toc-h3 > a {
      color: var(--toc-accent);
      border-left-color: var(--toc-accent);
      background: var(--toc-active-bg);
      font-weight: 700;
    }
    #toc .toc-num { opacity: 0.5; margin-right: 8px; }
    #toc .toc-empty { padding: 0 1rem; font-size: 0.85em; color: var(--text-muted); font-style: italic; }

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
      body { padding-left: calc(360px + 3rem); }
      #toc {
        position: fixed;
        top: 0;
        left: 0;
        width: 360px;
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
        width: 340px;
        height: 100vh;
        transform: translateX(-100%);
        transition: transform 0.2s;
      }
      #toc.open { transform: translateX(0); }
    }

    @media print {
      #toc, #toc-toggle, #toc-backdrop { display: none; }
    }
  </style>
</head>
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
  <script>
    ${SLUG_SOURCE}
    var tocObserver = null;
    var tocItems = [];
    var HLJS_LIGHT = 'https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.9.0/styles/github.min.css';
    var HLJS_DARK = 'https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.9.0/styles/github-dark.min.css';

    function setHtml(el, html) {
      while (el.firstChild) el.removeChild(el.firstChild);
      if (!html) return;
      var range = document.createRange();
      range.selectNodeContents(el);
      el.appendChild(range.createContextualFragment(html));
    }

    function getPreferredTheme() {
      var saved = localStorage.getItem('spec-display-theme');
      if (saved) return saved;
      return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }

    function applyTheme(theme) {
      document.documentElement.setAttribute('data-theme', theme);
      document.getElementById('theme-toggle').textContent = theme === 'dark' ? '\\u2600\\uFE0F' : '\\uD83C\\uDF19';
      document.getElementById('hljs-theme').href = theme === 'dark' ? HLJS_DARK : HLJS_LIGHT;
    }

    applyTheme(getPreferredTheme());

    document.getElementById('theme-toggle').addEventListener('click', function() {
      var current = document.documentElement.getAttribute('data-theme');
      var next = current === 'dark' ? 'light' : 'dark';
      localStorage.setItem('spec-display-theme', next);
      applyTheme(next);
    });

    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', function(e) {
      if (!localStorage.getItem('spec-display-theme')) {
        applyTheme(e.matches ? 'dark' : 'light');
      }
    });

    marked.setOptions({
      highlight: function(code, lang) {
        if (lang && hljs.getLanguage(lang)) {
          return hljs.highlight(code, { language: lang }).value;
        }
        return hljs.highlightAuto(code).value;
      }
    });

    var tokens = [];

    function buildEditIcon() {
      var icon = document.createElement('button');
      icon.type = 'button';
      icon.className = 'edit-icon';
      icon.setAttribute('aria-label', 'Edit block');
      icon.textContent = '\u270E';
      return icon;
    }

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

        wrapper.appendChild(buildEditIcon());

        container.appendChild(wrapper);
      }
    }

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
        }
      });
    }

    function cancelEdit(i) {
      var wrapper = document.querySelector('.block[data-block-index="' + i + '"]');
      if (!wrapper) return;
      wrapper.classList.remove('editing');
      setHtml(wrapper, marked.parser([tokens[i]]));
      wrapper.appendChild(buildEditIcon());
    }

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
        // Save succeeded. Re-render failures must not roll back tokens[i].raw —
        // the file on disk has newRaw, so the in-memory state has to match.
        try {
          renderBlocks(newSource);
          var items = buildToc();
          setupObserver(items);
          window.scrollTo(0, scrollY);
        } catch (renderErr) {
          console.error('Save succeeded but re-render failed:', renderErr);
        }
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
        var numMatch = text.match(/^(\d+(?:\.\d+)*\.?)\s+(.+)$/);
        if (numMatch) {
          var numSpan = document.createElement('span');
          numSpan.className = 'toc-num';
          numSpan.textContent = numMatch[1];
          a.appendChild(numSpan);
          a.appendChild(document.createTextNode(numMatch[2]));
        } else {
          a.textContent = text;
        }
        li.appendChild(a);
        list.appendChild(li);
        items.push({ heading: h, li: li });
      });
      return items;
    }

    var lastActiveLi = null;

    function scrollTocToActive(li) {
      var toc = document.getElementById('toc');
      if (!toc) return;
      var liRect = li.getBoundingClientRect();
      var tocRect = toc.getBoundingClientRect();
      var margin = 48;
      if (liRect.top < tocRect.top + margin) {
        toc.scrollTop += liRect.top - tocRect.top - margin;
      } else if (liRect.bottom > tocRect.bottom - margin) {
        toc.scrollTop += liRect.bottom - tocRect.bottom + margin;
      }
    }

    function setupObserver(items) {
      if (tocObserver) tocObserver.disconnect();
      tocItems = items;
      lastActiveLi = null;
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
        if (active) {
          active.li.classList.add('active');
          if (active.li !== lastActiveLi) {
            scrollTocToActive(active.li);
            lastActiveLi = active.li;
          }
        }
      }, { rootMargin: '0px 0px -70% 0px', threshold: 0 });
      items.forEach(function(it) { tocObserver.observe(it.heading); });
    }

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
      if (e.key === 'Escape' && document.getElementById('toc').classList.contains('open')) {
        closeDrawer();
      }
    });
    document.getElementById('toc-list').addEventListener('click', function(e) {
      if (e.target.closest('a')) closeDrawer();
    });

    loadContent();

    document.getElementById('content').addEventListener('click', function (e) {
      var icon = e.target.closest('.edit-icon');
      if (!icon) return;
      var wrapper = icon.closest('.block');
      if (!wrapper) return;
      var i = parseInt(wrapper.getAttribute('data-block-index'), 10);
      if (!isNaN(i)) enterEdit(i);
    });

    document.addEventListener('mousedown', function (e) {
      if (e.button !== 0) return;
      var openEditors = document.querySelectorAll('.block.editing');
      for (var k = 0; k < openEditors.length; k++) {
        var wrapper = openEditors[k];
        if (wrapper.contains(e.target)) continue;
        var i = parseInt(wrapper.getAttribute('data-block-index'), 10);
        if (!isNaN(i)) commitEdit(i);
      }
    });

    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      var openEditor = document.querySelector('.block.editing');
      if (!openEditor) return;
      e.stopPropagation();
      e.preventDefault();
      var i = parseInt(openEditor.getAttribute('data-block-index'), 10);
      if (!isNaN(i)) cancelEdit(i);
    }, { capture: true });

    function connectWs() {
      var ws = new WebSocket('ws://' + location.host);
      var statusEl = document.getElementById('status');

      ws.onopen = function() {
        statusEl.textContent = 'live';
        statusEl.className = '';
      };

      ws.onmessage = function() {
        loadContent();
      };

      ws.onclose = function() {
        statusEl.textContent = 'reconnecting...';
        statusEl.className = 'disconnected';
        setTimeout(connectWs, 2000);
      };

      ws.onerror = function() {
        ws.close();
      };
    }

    connectWs();
  <\/script>
</body>
</html>`;
}

function startServer() {
  return new Promise((resolve) => {
    const host = process.env.SPEC_DISPLAY_HOST || DEFAULT_HOST;
    const port = parseInt(process.env.SPEC_DISPLAY_PORT || DEFAULT_PORT, 10);
    const file = process.env.SPEC_DISPLAY_FILE || '';

    const clients = new Set();
    let lastActivity = Date.now();
    let suppressWatchUntil = 0;

    function touchActivity() {
      lastActivity = Date.now();
    }

    function broadcast(msg) {
      if (Date.now() < suppressWatchUntil) return;
      const payload = Buffer.from(JSON.stringify(msg));
      const frame = encodeFrame(OPCODES.TEXT, payload);
      for (const socket of clients) {
        try { socket.write(frame); } catch (_) { clients.delete(socket); }
      }
    }

    // Watch the parent directory and filter for the target filename.
    // fs.watch on individual files is unreliable on macOS after recreation.
    const watchDir = path.dirname(file);
    const watchBase = path.basename(file);
    let debounceTimer = null;
    let activeWatcher = null;
    let activePollTimer = null;

    function startWatcher() {
      try {
        activeWatcher = fs.watch(watchDir, (eventType, filename) => {
          if (filename !== watchBase) return;
          clearTimeout(debounceTimer);
          debounceTimer = setTimeout(() => {
            fs.access(file, fs.constants.F_OK, (err) => {
              if (!err) broadcast({ type: 'update' });
            });
          }, 200);
        });
        activeWatcher.on('error', () => pollUntilExists());
      } catch (_) {
        pollUntilExists();
      }
    }

    function pollUntilExists() {
      activePollTimer = setInterval(() => {
        fs.access(file, fs.constants.F_OK, (err) => {
          if (!err) { clearInterval(activePollTimer); activePollTimer = null; startWatcher(); }
        });
      }, 500);
    }

    function stopWatching() {
      clearTimeout(debounceTimer);
      debounceTimer = null;
      if (activeWatcher) { try { activeWatcher.close(); } catch (_) {} activeWatcher = null; }
      if (activePollTimer) { clearInterval(activePollTimer); activePollTimer = null; }
    }

    startWatcher();

    const server = http.createServer((req, res) => {
      touchActivity();
      if (req.url === '/') {
        const html = buildHtml(file);
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
      } else if (req.url === '/content' && req.method === 'GET') {
        try {
          const content = fs.readFileSync(file, 'utf8');
          res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end(content);
        } catch (err) {
          res.writeHead(500);
          res.end('Error reading file');
        }
      } else if (req.url === '/content' && req.method === 'PUT') {
        const declared = parseInt(req.headers['content-length'] || '0', 10);
        const MAX_BODY = 5 * 1024 * 1024;
        if (!declared || declared > MAX_BODY) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ status: 'error', message: 'Body must be between 1 byte and 5 MB' }));
          req.resume();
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
            suppressWatchUntil = Date.now() + 1500;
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
      } else {
        res.writeHead(404);
        res.end('Not found');
      }
    });

    server.on('upgrade', (req, socket) => {
      const clientKey = req.headers['sec-websocket-key'];
      if (!clientKey) { socket.destroy(); return; }

      const acceptKey = computeAcceptKey(clientKey);
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        'Sec-WebSocket-Accept: ' + acceptKey + '\r\n\r\n'
      );

      clients.add(socket);
      touchActivity();

      let buf = Buffer.alloc(0);
      socket.on('data', (chunk) => {
        touchActivity();
        buf = Buffer.concat([buf, chunk]);
        while (true) {
          const frame = decodeFrame(buf);
          if (!frame) break;
          buf = buf.slice(frame.bytesConsumed);
          if (frame.opcode === OPCODES.PING) {
            socket.write(encodeFrame(OPCODES.PONG, frame.payload));
          } else if (frame.opcode === OPCODES.CLOSE) {
            socket.write(encodeFrame(OPCODES.CLOSE, Buffer.alloc(0)));
            socket.end();
          }
        }
      });

      socket.on('close', () => clients.delete(socket));
      socket.on('error', () => clients.delete(socket));
    });

    server.listen(port, host, () => {
      const actualPort = server.address().port;
      const pidFile = `/tmp/spec-display-${actualPort}.pid`;

      fs.writeFileSync(pidFile, String(process.pid));

      const originalClose = server.close.bind(server);
      server.close = (cb) => {
        stopWatching();
        for (const socket of clients) {
          try { socket.destroy(); } catch (_) {}
        }
        clients.clear();
        return originalClose(cb);
      };

      server.on('close', () => {
        try { fs.unlinkSync(pidFile); } catch (_) {}
      });

      const url = `http://${host}:${actualPort}`;

      console.log(JSON.stringify({
        type: 'server-started',
        port: actualPort,
        pid: process.pid,
        url,
        file,
      }));

      if (process.env.SPEC_DISPLAY_NO_OPEN !== '1') {
        execFile(getOpenCommand(), [url], (err) => {
          if (err) console.error('Failed to open browser:', err.message);
        });
      }

      const ownerPid = process.env.SPEC_DISPLAY_OWNER_PID
        ? parseInt(process.env.SPEC_DISPLAY_OWNER_PID, 10)
        : null;

      const IDLE_TIMEOUT_MS = 48 * 60 * 60 * 1000;

      const interval = setInterval(() => {
        if (ownerPid) {
          try {
            process.kill(ownerPid, 0);
          } catch (_) {
            server.close();
            clearInterval(interval);
            return;
          }
        }

        if (Date.now() - lastActivity > IDLE_TIMEOUT_MS) {
          server.close();
          clearInterval(interval);
        }
      }, 60 * 1000);

      interval.unref();

      resolve(server);
    });

  });
}

module.exports = { computeAcceptKey, encodeFrame, decodeFrame, OPCODES, startServer, getOpenCommand };

if (require.main === module) {
  startServer().catch((err) => {
    console.error(JSON.stringify({ error: String(err) }));
    process.exit(1);
  });
}
