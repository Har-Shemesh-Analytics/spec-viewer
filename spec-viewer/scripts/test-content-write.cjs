const http = require('http');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const os = require('os');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-display-write-test-'));
const testFile = path.join(testDir, 'test.md');
fs.writeFileSync(testFile, '# Hello\n');

process.env.SPEC_DISPLAY_FILE = testFile;
process.env.SPEC_DISPLAY_HOST = '127.0.0.1';
process.env.SPEC_DISPLAY_PORT = '0';
process.env.SPEC_DISPLAY_NO_OPEN = '1';

const { startServer } = require('./server.cjs');

function request(method, urlPath, body, port) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      method,
      hostname: '127.0.0.1',
      port,
      path: urlPath,
      headers: body
        ? { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': Buffer.byteLength(body) }
        : {}
    }, (res) => {
      let data = '';
      res.on('data', (c) => data += c);
      res.on('end', () => resolve({ status: res.statusCode, body: data }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

async function runTests() {
  const server = await startServer();
  const port = server.address().port;
  try {
    // Happy path: PUT new content; file on disk matches exactly
    const newSource = '# Updated\n\nA new paragraph with utf-8: café 日本語.\n';
    const ok = await request('PUT', '/content', newSource, port);
    assert.strictEqual(ok.status, 200);
    assert.strictEqual(ok.body, '{"status":"ok"}');
    assert.strictEqual(fs.readFileSync(testFile, 'utf8'), newSource);

    // Empty body -> 400
    const empty = await request('PUT', '/content', '', port);
    assert.strictEqual(empty.status, 400);

    // Oversized body -> 400 (server should reject before reading the whole body)
    const tooBig = 'x'.repeat(5 * 1024 * 1024 + 1);
    const big = await request('PUT', '/content', tooBig, port);
    assert.strictEqual(big.status, 400);

    // Write after the file is gone -> 500 with an error message
    fs.rmSync(testFile);
    fs.rmdirSync(testDir);
    const gone = await request('PUT', '/content', '# Anything\n', port);
    assert.strictEqual(gone.status, 500);

    console.log('All content-write tests passed');
  } finally {
    server.close();
    if (fs.existsSync(testDir)) fs.rmSync(testDir, { recursive: true });
  }
}

runTests().catch((err) => { console.error(err); process.exit(1); });
