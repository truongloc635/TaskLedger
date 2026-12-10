// Kiểm thử bảng chuyển trạng thái của applyChainEvent (M05-R09). Phần này là hàm thuần nên KHÔNG
// cần MySQL. Phần chạy thật với database (transaction, chống trùng...) nằm trong tasks.test.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHAIN_TRANSITIONS, isTransitionAllowed } from '../src/tasks/applyChainEvent.js';

const ALL_STATUSES = ['PENDING_CHAIN', 'ASSIGNED', 'IN_PROGRESS', 'SUBMITTED', 'COMPLETED', 'CANCELLED'];

/** Bảng T1 đến T7 chép tay từ tài liệu thiết kế, để đối chiếu với code. */
const EXPECTED_FROM_STATUSES = {
  Create: ['PENDING_CHAIN'],
  Accept: ['ASSIGNED'],
  Feedback: ['ASSIGNED', 'IN_PROGRESS'],
  Submit: ['IN_PROGRESS'],
  Rework: ['SUBMITTED'],
  Complete: ['SUBMITTED'],
  Cancel: ['ASSIGNED', 'IN_PROGRESS', 'SUBMITTED'],
};

test('Nghiệm thu 4: mỗi hành động chỉ được áp dụng từ đúng các trạng thái trong bảng T1 đến T7', () => {
  for (const [action, allowedStatuses] of Object.entries(EXPECTED_FROM_STATUSES)) {
    for (const status of ALL_STATUSES) {
      assert.equal(
        isTransitionAllowed({ status }, action),
        allowedStatuses.includes(status),
        `${action} từ ${status}`,
      );
    }
  }
});

test('Trạng thái đích đúng bảng; báo không làm được thì giữ nguyên trạng thái', () => {
  const nextStatusByAction = Object.fromEntries(
    Object.entries(CHAIN_TRANSITIONS).map(([action, transition]) => [action, transition.nextStatus]),
  );
  assert.deepEqual(nextStatusByAction, {
    Create: 'ASSIGNED',
    Accept: 'IN_PROGRESS',
    Feedback: null,
    Submit: 'SUBMITTED',
    Rework: 'IN_PROGRESS',
    Complete: 'COMPLETED',
    Cancel: 'CANCELLED',
  });
});
