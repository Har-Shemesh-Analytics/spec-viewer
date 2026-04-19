const http = require('http');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const os = require('os');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-display-test-'));
const testFile = path.join(testDir, 'test.md');
fs.writeFileSync(testFile, '# Hello World\n\nThis is a test.');

process.env.SPEC_DISPLAY_FILE = testFile;
process.env.SPEC_DISPLAY_HOST = '127.0.0.1';
process.env.SPEC_DISPLAY_PORT = '0';
process.env.SPEC_DISPLAY_NO_OPEN = '1';

const { startServer } = require('./server.cjs');

function fetch(urlPath) {
  return new Promise((resolve, reject) => {
    http.get(`http://127.0.0.1:${server.address().port}${urlPath}`, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => resolve({ status: res.statusCode, body: data, headers: res.headers }));
    }).on('error', reject);
  });
}

let server;

async function runTests() {
  server = await startServer();
  try {
    // GET / should return HTML containing marked CDN script
    const index = await fetch('/');
    assert.strictEqual(index.status, 200);
    assert(index.headers['content-type'].includes('text/html'));
    assert(index.body.includes('marked'), 'HTML shell should load marked library');

    // GET /content should return raw markdown
    const content = await fetch('/content');
    assert.strictEqual(content.status, 200);
    assert.strictEqual(content.body, '# Hello World\n\nThis is a test.');

    // GET /unknown should return 404
    const notFound = await fetch('/unknown');
    assert.strictEqual(notFound.status, 404);

    console.log('All HTTP server tests passed');
  } finally {
    server.close();
    fs.rmSync(testDir, { recursive: true });
  }
}

runTests().catch(err => { console.error(err); process.exit(1); });
