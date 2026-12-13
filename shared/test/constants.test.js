import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isUuidV4, TASK_ACTIONS, TASK_ACTION_LABEL, TASK_STATUS, isClosed } from '../src/constants.js';

test('nhận UUID v4 hợp lệ, từ chối chuỗi lạ và mẫu SQL Injection', () => {
  assert.equal(isUuidV4('11111111-1111-4111-8111-000000000001'), true);
  assert.equal(isUuidV4("' OR '1'='1"), false);
  assert.equal(isUuidV4({ $ne: null }), false);
});
test('đủ 7 hành động T1 đến T7, hành động nào cũng có nhãn tiếng Việt', () => {
  assert.deepEqual(TASK_ACTIONS, ['create', 'accept', 'feedback', 'submit', 'rework', 'complete', 'cancel']);
  for (const action of TASK_ACTIONS) assert.ok(TASK_ACTION_LABEL[action]);
});
test('không còn trạng thái chờ blockchain', () => {
  assert.equal(TASK_STATUS.PENDING_CHAIN, undefined);
});
test('isClosed', () => {
  assert.equal(isClosed('COMPLETED'), true);
  assert.equal(isClosed('SUBMITTED'), false);
});
