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
process.env.SPEC_DISPLAY_NO_OPEN = '1';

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
    assert(!index.body.includes('module.exports = slugify'), 'shell must not leak module.exports into the browser');

    assert(index.body.includes('@media (min-width: 1200px)'), 'shell must have wide-viewport media query');
    assert(index.body.includes('@media (max-width: 1199px)'), 'shell must have narrow-viewport media query');
    assert(index.body.includes('@media print'), 'shell must hide sidebar in print');
    assert(index.body.includes('translateX(-100%)'), 'shell must slide drawer off-screen by default on narrow viewports');

    assert(index.body.includes('function buildToc'), 'shell must include buildToc function');
    assert(index.body.includes("querySelectorAll('#content h1, #content h2, #content h3')"),
           'buildToc must walk h1-h3');

    assert(index.body.includes('IntersectionObserver'), 'shell must use IntersectionObserver');
    assert(index.body.includes('0px 0px -70% 0px'), 'shell must bias observer toward top of viewport');

    assert(index.body.includes("'Escape'") || index.body.includes('"Escape"'),
           'shell must listen for Escape key to close drawer');
    assert(index.body.includes("getElementById('toc-toggle')"),
           'shell must wire the toggle button');

    assert(index.body.includes('data-block-index'), 'served HTML should declare data-block-index');
    assert(index.body.includes('function renderBlocks'), 'served HTML should define renderBlocks');
    assert(index.body.includes('createContextualFragment'), 'served HTML should use createContextualFragment for HTML insertion');

    assert(index.body.includes('edit-icon'), 'served HTML should have .edit-icon class');
    assert(index.body.includes('aria-label="Edit block"') || index.body.includes("aria-label='Edit block'"),
           'edit icon needs an accessible label');

    assert(index.body.includes('function enterEdit'), 'served HTML should define enterEdit');
    assert(index.body.includes('function cancelEdit'), 'served HTML should define cancelEdit');
    assert(index.body.includes('block-editor'), 'served HTML should have .block-editor CSS class');
    assert(index.body.includes('block-editor-error'), 'editor should reserve a hidden error span for save failures');

    assert(/fetch\(['"]\/content['"],\s*\{\s*method:\s*['"]PUT['"]/.test(index.body),
           'served HTML should PUT to /content from commitEdit');

    const content = await fetch(port, '/content');
    assert.strictEqual(content.body, '# Hello');

    console.log('All ToC shell tests passed');
  } finally {
    server.close();
    fs.rmSync(testDir, { recursive: true });
  }
}

runTests().catch(err => { console.error(err); process.exit(1); });
