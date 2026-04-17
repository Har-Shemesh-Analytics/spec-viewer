const assert = require('assert');
const slugify = require('./slug.cjs');

assert.strictEqual(slugify('Purpose'), 'purpose');
assert.strictEqual(slugify('3.2 Heading-to-content mapping'), '3-2-heading-to-content-mapping');
assert.strictEqual(slugify('Hello, World!'), 'hello-world');
assert.strictEqual(slugify('  leading and trailing  '), 'leading-and-trailing');
assert.strictEqual(slugify('multiple   spaces'), 'multiple-spaces');
assert.strictEqual(slugify('---punctuation---'), 'punctuation');
assert.strictEqual(slugify(''), 'section');
assert.strictEqual(slugify('!!!'), 'section');
assert.strictEqual(slugify('café'), 'caf');
assert.strictEqual(slugify(42), '42');

console.log('All slug tests passed');
