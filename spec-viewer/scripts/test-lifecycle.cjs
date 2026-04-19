const fs = require('fs');
const path = require('path');
const assert = require('assert');
const os = require('os');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-display-test-'));
const testFile = path.join(testDir, 'test.md');
fs.writeFileSync(testFile, '# Test');

process.env.SPEC_DISPLAY_FILE = testFile;
process.env.SPEC_DISPLAY_HOST = '127.0.0.1';
process.env.SPEC_DISPLAY_PORT = '0';
process.env.SPEC_DISPLAY_OWNER_PID = '';
process.env.SPEC_DISPLAY_NO_OPEN = '1';

const { startServer } = require('./server.cjs');

async function runTests() {
  // Capture stdout to verify JSON output
  const originalWrite = process.stdout.write;
  let stdoutCapture = '';
  process.stdout.write = function(chunk) {
    stdoutCapture += chunk.toString();
    return originalWrite.apply(this, arguments);
  };

  const server = await startServer();
  const port = server.address().port;

  process.stdout.write = originalWrite;

  try {
    // PID file should exist
    const pidFile = `/tmp/spec-display-${port}.pid`;
    assert(fs.existsSync(pidFile), 'PID file should be created');
    const pid = parseInt(fs.readFileSync(pidFile, 'utf-8').trim());
    assert.strictEqual(pid, process.pid, 'PID file should contain current process PID');

    // JSON output should contain required fields
    const jsonLine = stdoutCapture.split('\n').find(l => l.includes('server-started'));
    assert(jsonLine, 'Server should output server-started JSON to stdout');
    const info = JSON.parse(jsonLine);
    assert.strictEqual(info.type, 'server-started');
    assert.strictEqual(info.port, port);
    assert.strictEqual(info.pid, process.pid);
    assert(info.url.includes(String(port)), 'URL should contain port');
    assert(info.file, 'JSON should include file path');

    assert(server.listening, 'Server should be listening');

    console.log('All lifecycle tests passed');
  } finally {
    server.close();
    // Verify PID file is cleaned up on close
    const pidFile = `/tmp/spec-display-${port}.pid`;
    // Give server.close a moment
    await new Promise(r => setTimeout(r, 100));
    assert(!fs.existsSync(pidFile), 'PID file should be removed on close');
    fs.rmSync(testDir, { recursive: true });
  }
}

runTests().catch(err => { console.error(err); process.exit(1); });
