import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertLocalTarget } from '../lib/guard.js';

test('cho phép localhost', () => {
  assert.equal(assertLocalTarget('https://localhost:8443'), 'https://localhost:8443');
  assert.equal(assertLocalTarget('https://127.0.0.1:8443'), 'https://127.0.0.1:8443');
});
test('từ chối mọi đích khác', () => {
  assert.throws(() => assertLocalTarget('https://example.com'));
  assert.throws(() => assertLocalTarget('https://192.168.1.5:8443'));
});
