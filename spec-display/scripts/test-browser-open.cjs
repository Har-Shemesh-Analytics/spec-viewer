const assert = require('assert');
const { getOpenCommand } = require('./server.cjs');

// On macOS, should return 'open'. On Linux, should return 'xdg-open'.
const cmd = getOpenCommand();
const platform = process.platform;
if (platform === 'darwin') {
  assert.strictEqual(cmd, 'open', 'macOS should use open');
} else if (platform === 'linux') {
  assert.strictEqual(cmd, 'xdg-open', 'Linux should use xdg-open');
} else {
  console.log('SKIP: platform detection test only runs on macOS/Linux');
}

console.log('All browser open tests passed');
