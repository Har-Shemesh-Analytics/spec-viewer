const http = require('http');
const net = require('net');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const os = require('os');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-display-test-'));
const testFile = path.join(testDir, 'test.md');
fs.writeFileSync(testFile, '# Original');

process.env.SPEC_DISPLAY_FILE = testFile;
process.env.SPEC_DISPLAY_HOST = '127.0.0.1';
process.env.SPEC_DISPLAY_PORT = '0';
process.env.SPEC_DISPLAY_NO_OPEN = '1';

const { startServer, OPCODES } = require('./server.cjs');

function connectWebSocket(port) {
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
      const response = data.toString();
      if (response.includes('101')) resolve(socket);
      else reject(new Error('WebSocket upgrade failed: ' + response));
    });
    socket.on('error', reject);
  });
}

async function runTests() {
  const server = await startServer();
  const port = server.address().port;
  try {
    const ws = await connectWebSocket(port);

    // Wait for update message after file change
    const updateReceived = new Promise((resolve) => {
      ws.on('data', (data) => {
        // Parse the WebSocket frame to extract the JSON payload
        const opcode = data[0] & 0x0F;
        if (opcode === OPCODES.TEXT) {
          const len = data[1] & 0x7F;
          const payload = data.slice(2, 2 + len).toString();
          const msg = JSON.parse(payload);
          if (msg.type === 'update') resolve(msg);
        }
      });
    });

    // Modify the file
    fs.writeFileSync(testFile, '# Updated');

    // Should receive update within 1 second
    const msg = await Promise.race([
      updateReceived,
      new Promise((_, reject) => setTimeout(() => reject(new Error('Timeout: no update received')), 2000))
    ]);

    assert.strictEqual(msg.type, 'update');

    ws.destroy();
    console.log('All file watch tests passed');
  } finally {
    server.close();
    fs.rmSync(testDir, { recursive: true });
  }
}

runTests().catch(err => { console.error(err); process.exit(1); });
