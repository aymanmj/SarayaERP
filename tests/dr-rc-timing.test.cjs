const { test } = require('node:test');
const assert = require('node:assert/strict');
const { combinedRecoveryMs } = require('../scripts/dr-rc-stack-drill.cjs');

const pacs = { passed: true, rtoMs: 1302.71 };
const vault = { passed: true, rtoMs: 717.49 };

test('includes the full HIS, clearinghouse and uploads subtotal once', () => {
  assert.equal(combinedRecoveryMs({ status: 'PASSED', totalRecoveryMs: 12921 }, pacs, vault), 14941.2);
});

test('missing, invalid or failed measurements cannot yield a passing drill', () => {
  for (const totalRecoveryMs of [undefined, 0, NaN, Infinity, -1]) {
    assert.throws(() => combinedRecoveryMs({ status: 'PASSED', totalRecoveryMs }, pacs, vault));
  }
  assert.throws(() => combinedRecoveryMs({ status: 'FAILED', totalRecoveryMs: 100 }, pacs, vault));
});
