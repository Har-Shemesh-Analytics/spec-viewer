const crypto = require('crypto');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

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
  <link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.9.0/styles/github.min.css">
  <script src="https://cdn.jsdelivr.net/npm/marked/marked.min.js"></script>
  <script src="https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.9.0/highlight.min.js"></script>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif;
      font-size: 16px;
      line-height: 1.6;
      color: #24292e;
      background: #fff;
      padding: 2rem 1rem;
    }
    #shell { max-width: 800px; margin: 0 auto; }
    header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 2rem;
      padding-bottom: 1rem;
      border-bottom: 1px solid #e1e4e8;
    }
    header h1 { font-size: 1.1rem; font-weight: 600; color: #586069; }
    #status {
      font-size: 0.8rem;
      padding: 2px 8px;
      border-radius: 12px;
      background: #f1f8ff;
      color: #0366d6;
      border: 1px solid #c8e1ff;
    }
    #status.disconnected { background: #fff5f5; color: #cb2431; border-color: #ffdce0; }
    #content h1, #content h2, #content h3, #content h4, #content h5, #content h6 {
      margin-top: 1.5rem;
      margin-bottom: 0.5rem;
      font-weight: 600;
      line-height: 1.25;
    }
    #content h1 { font-size: 2rem; border-bottom: 1px solid #e1e4e8; padding-bottom: 0.3rem; }
    #content h2 { font-size: 1.5rem; border-bottom: 1px solid #e1e4e8; padding-bottom: 0.3rem; }
    #content p { margin-bottom: 1rem; }
    #content ul, #content ol { margin-bottom: 1rem; padding-left: 2rem; }
    #content li { margin-bottom: 0.25rem; }
    #content code {
      background: #f6f8fa;
      padding: 0.2em 0.4em;
      border-radius: 3px;
      font-size: 0.9em;
      font-family: 'SFMono-Regular', Consolas, 'Liberation Mono', Menlo, monospace;
    }
    #content pre { background: #f6f8fa; border-radius: 6px; padding: 1rem; overflow-x: auto; margin-bottom: 1rem; }
    #content pre code { background: none; padding: 0; font-size: 0.875rem; }
    #content blockquote { border-left: 4px solid #e1e4e8; padding: 0 1rem; color: #6a737d; margin-bottom: 1rem; }
    #content table { border-collapse: collapse; width: 100%; margin-bottom: 1rem; }
    #content th, #content td { border: 1px solid #e1e4e8; padding: 6px 13px; }
    #content th { background: #f6f8fa; font-weight: 600; }
    #content tr:nth-child(even) { background: #f6f8fa; }
    #content a { color: #0366d6; text-decoration: none; }
    #content a:hover { text-decoration: underline; }
    #content hr { border: 0; border-top: 1px solid #e1e4e8; margin: 1.5rem 0; }
    #content img { max-width: 100%; }
  </style>
</head>
<body>
  <div id="shell">
    <header>
      <h1>${displayName}</h1>
      <span id="status">live</span>
    </header>
    <div id="content"></div>
  </div>
  <script>
    marked.setOptions({
      highlight: function(code, lang) {
        if (lang && hljs.getLanguage(lang)) {
          return hljs.highlight(code, { language: lang }).value;
        }
        return hljs.highlightAuto(code).value;
      }
    });

    function loadContent() {
      fetch('/content')
        .then(r => r.text())
        .then(md => {
          document.getElementById('content').innerHTML = marked.parse(md);
        })
        .catch(console.error);
    }

    loadContent();

    function connectWs() {
      const ws = new WebSocket('ws://' + location.host);
      const statusEl = document.getElementById('status');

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
  </script>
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

    function touchActivity() {
      lastActivity = Date.now();
    }

    function broadcast(msg) {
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

    function startWatcher() {
      try {
        const watcher = fs.watch(watchDir, (eventType, filename) => {
          if (filename !== watchBase) return;
          clearTimeout(debounceTimer);
          debounceTimer = setTimeout(() => {
            fs.access(file, fs.constants.F_OK, (err) => {
              if (!err) broadcast({ type: 'update' });
            });
          }, 200);
        });
        watcher.on('error', () => pollUntilExists());
      } catch (_) {
        pollUntilExists();
      }
    }

    function pollUntilExists() {
      const timer = setInterval(() => {
        fs.access(file, fs.constants.F_OK, (err) => {
          if (!err) { clearInterval(timer); startWatcher(); }
        });
      }, 500);
    }

    startWatcher();

    const server = http.createServer((req, res) => {
      touchActivity();
      if (req.url === '/') {
        const html = buildHtml(file);
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
      } else if (req.url === '/content') {
        try {
          const content = fs.readFileSync(file, 'utf8');
          res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end(content);
        } catch (err) {
          res.writeHead(500);
          res.end('Error reading file');
        }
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

      execFile(getOpenCommand(), [url], (err) => {
        if (err) console.error('Failed to open browser:', err.message);
      });

      const ownerPid = process.env.SPEC_DISPLAY_OWNER_PID
        ? parseInt(process.env.SPEC_DISPLAY_OWNER_PID, 10)
        : null;

      const IDLE_TIMEOUT_MS = 30 * 60 * 1000;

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
