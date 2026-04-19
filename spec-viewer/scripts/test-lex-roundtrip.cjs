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
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      }).on('error', reject);
    }
    go(url, maxRedirects);
  });
}

function tryEvalMarked(src) {
  const ctx = { console };
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  if (!ctx.marked || typeof ctx.marked.lexer !== 'function') {
    throw new Error('marked.lexer not available after evaluating CDN bundle');
  }
  return ctx.marked;
}

async function loadMarked() {
  if (fs.existsSync(cachePath)) {
    try {
      return tryEvalMarked(fs.readFileSync(cachePath, 'utf8'));
    } catch (err) {
      // Corrupt or stale cache — drop it and re-download.
      console.warn('[test-lex-roundtrip] cache unusable (' + err.message + '), re-fetching');
      try { fs.unlinkSync(cachePath); } catch (_) {}
    }
  }
  const src = await fetchFollowingRedirects(MARKED_URL);
  fs.writeFileSync(cachePath, src);
  return tryEvalMarked(src);
}

function describeDrift(file, src, tokens) {
  let offset = 0;
  for (let i = 0; i < tokens.length; i++) {
    const raw = tokens[i].raw;
    const slice = src.slice(offset, offset + raw.length);
    if (raw !== slice) {
      const snippet = (s) => JSON.stringify(s.slice(0, 60) + (s.length > 60 ? '…' : ''));
      return (
        'roundtrip drift in ' + file + ' at token[' + i + '] (type=' + tokens[i].type + ', offset=' + offset + ')\n' +
        '  token.raw = ' + snippet(raw) + '\n' +
        '  source    = ' + snippet(slice)
      );
    }
    offset += raw.length;
  }
  if (offset !== src.length) {
    return 'roundtrip drift in ' + file + ': tokens consumed ' + offset + ' of ' + src.length + ' bytes (trailing ' + (src.length - offset) + ' bytes missing)';
  }
  return 'roundtrip drift in ' + file + ' (no single token mismatched; joined string differs at an unknown offset)';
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
    if (joined !== src) {
      throw new Error(describeDrift(file, src, tokens));
    }
  }

  console.log('All lex roundtrip tests passed (' + specs.length + ' specs)');
}

runTests().catch((err) => { console.error(err.message); process.exit(1); });
