import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalJson, isUuidV4 } from '@taskledger/shared';

test('server dùng được thư viện shared qua npm workspaces', () => {
  assert.equal(canonicalJson({ b: 1, a: 1 }), '{"a":1,"b":1}');
  assert.equal(isUuidV4('11111111-1111-4111-8111-000000000001'), true);
});
