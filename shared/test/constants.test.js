import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isUuidV4, CHAIN_ACTIONS, isClosed } from '../src/constants.js';

test('nhận UUID v4 hợp lệ, từ chối chuỗi lạ và mẫu SQL Injection', () => {
  assert.equal(isUuidV4('11111111-1111-4111-8111-000000000001'), true);
  assert.equal(isUuidV4("' OR '1'='1"), false);
  assert.equal(isUuidV4({ $ne: null }), false);
});
test('thứ tự hành động khớp enum Action của contract', () => {
  assert.deepEqual(CHAIN_ACTIONS, ['Create', 'Accept', 'Feedback', 'Submit', 'Rework', 'Complete', 'Cancel']);
});
test('isClosed', () => {
  assert.equal(isClosed('COMPLETED'), true);
  assert.equal(isClosed('SUBMITTED'), false);
});
