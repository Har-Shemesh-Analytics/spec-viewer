const http = require('http');
const net = require('net');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const os = require('os');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-display-suppress-test-'));
const testFile = path.join(testDir, 'test.md');
fs.writeFileSync(testFile, '# Original\n');

process.env.SPEC_DISPLAY_FILE = testFile;
process.env.SPEC_DISPLAY_HOST = '127.0.0.1';
process.env.SPEC_DISPLAY_PORT = '0';
process.env.SPEC_DISPLAY_NO_OPEN = '1';

const { startServer, OPCODES } = require('./server.cjs');

function connectWs(port) {
  return new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString('base64');
    const socket = net.createConnection(port, '127.0.0.1', () => {
      socket.write(
        'GET / HTTP/1.1\r\n' +
        'Host: 127.0.0.1:' + port + '\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        'Sec-WebSocket-Key: ' + key + '\r\n' +
        'Sec-WebSocket-Version: 13\r\n\r\n'
      );
    });
    socket.once('data', (data) => {
      if (data.toString().includes('101')) resolve(socket);
      else reject(new Error('WS upgrade failed'));
    });
    socket.on('error', reject);
  });
}

function listenForUpdates(socket) {
  const updates = [];
  socket.on('data', (data) => {
    const opcode = data[0] & 0x0F;
    if (opcode !== OPCODES.TEXT) return;
    const len = data[1] & 0x7F;
    const payload = data.slice(2, 2 + len).toString();
    try {
      const msg = JSON.parse(payload);
      if (msg.type === 'update') updates.push(msg);
    } catch (_) { }
  });
  return updates;
}

function putContent(port, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      method: 'PUT',
      hostname: '127.0.0.1',
      port,
      path: '/content',
      headers: { 'Content-Type': 'text/plain', 'Content-Length': Buffer.byteLength(body) }
    }, (res) => {
      res.on('data', () => {});
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function runTests() {
  const server = await startServer();
  const port = server.address().port;
  try {
    const ws = await connectWs(port);
    const updates = listenForUpdates(ws);

    const status = await putContent(port, '# From PUT\n');
    assert.strictEqual(status, 200);
    await sleep(1000);
    assert.strictEqual(updates.length, 0, 'PUT should not trigger a broadcast');

    await sleep(800);
    fs.writeFileSync(testFile, '# From external\n');

    await sleep(700);
    assert.strictEqual(updates.length, 1, 'External write should trigger one broadcast');

    ws.destroy();
    console.log('All self-write suppression tests passed');
  } finally {
    server.close();
    fs.rmSync(testDir, { recursive: true });
  }
}

runTests().catch((err) => { console.error(err); process.exit(1); });
