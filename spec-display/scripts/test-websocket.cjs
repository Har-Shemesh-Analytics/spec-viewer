const assert = require('assert');
const { computeAcceptKey, encodeFrame, decodeFrame, OPCODES } = require('./server.cjs');

// Test accept key computation (known test vector from RFC 6455 Section 4.2.2)
const testKey = 'dGhlIHNhbXBsZSBub25jZQ==';
const expected = 's3pPLMBiTxaQ9kYGzzhZRbK+xOo=';
assert.strictEqual(computeAcceptKey(testKey), expected, 'Accept key must match RFC 6455 test vector');

// Test frame round-trip: encode a text frame, then decode with mask applied
const payload = Buffer.from('hello');
const encoded = encodeFrame(OPCODES.TEXT, payload);
assert.strictEqual(encoded[0] & 0x0F, OPCODES.TEXT, 'Opcode should be TEXT');
assert.strictEqual(encoded[1], 5, 'Payload length should be 5');

// Test decoding a masked client frame
const mask = Buffer.from([0x12, 0x34, 0x56, 0x78]);
const maskedPayload = Buffer.alloc(payload.length);
for (let i = 0; i < payload.length; i++) {
  maskedPayload[i] = payload[i] ^ mask[i % 4];
}
const clientFrame = Buffer.alloc(2 + 4 + payload.length);
clientFrame[0] = 0x81; // FIN + TEXT
clientFrame[1] = 0x80 | payload.length; // MASK bit + length
mask.copy(clientFrame, 2);
maskedPayload.copy(clientFrame, 6);

const decoded = decodeFrame(clientFrame);
assert.strictEqual(decoded.opcode, OPCODES.TEXT);
assert.strictEqual(decoded.payload.toString(), 'hello');
assert.strictEqual(decoded.bytesConsumed, clientFrame.length);

console.log('All WebSocket tests passed');
