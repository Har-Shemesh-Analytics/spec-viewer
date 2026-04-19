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
