// Kiểm thử policy.js (M05-R02). Hàm thuần nên KHÔNG cần MySQL: chạy được ở mọi máy.
// Mỗi test là một dòng trong bảng quyền R-ACL-01, R-ACL-02, R-ACL-06, BR-07.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canViewTask, seesOnlyClosedSummary } from '../src/policy.js';

const leaderA = { id: 'leader-a', role: 'LEADER', clearance: 3 };
const leaderB = { id: 'leader-b', role: 'LEADER', clearance: 3 };
const admin = { id: 'admin', role: 'ADMIN', clearance: null };
const staffInTask = { id: 'staff-1', role: 'STAFF', clearance: 2 };
const staffOutsideTask = { id: 'staff-9', role: 'STAFF', clearance: 3 };

/** Nhiệm vụ cấp 2 (Tối mật) của Lãnh đạo A, thành viên là staff-1. */
const buildTask = (overrides = {}) => ({
  id: 'task-1',
  leader_id: 'leader-a',
  classification: 2,
  status: 'IN_PROGRESS',
  memberIds: ['staff-1'],
  ...overrides,
});

test('Lãnh đạo xem được nhiệm vụ mình tạo, kể cả khi chưa lên chain', () => {
  assert.equal(canViewTask(leaderA, buildTask()), true);
  assert.equal(canViewTask(leaderA, buildTask({ status: 'PENDING_CHAIN' })), true);
});

test('Nghiệm thu 1: Lãnh đạo B KHÔNG xem được nhiệm vụ của Lãnh đạo A', () => {
  assert.equal(canViewTask(leaderB, buildTask()), false);
});

test('Nghiệm thu 1: Quản trị viên không xem được nhiệm vụ nào', () => {
  assert.equal(canViewTask(admin, buildTask()), false);
});

test('Nhân viên là thành viên và đủ cấp mật thì xem được', () => {
  assert.equal(canViewTask(staffInTask, buildTask()), true);
});

test('Nghiệm thu 1: Nhân viên không được giao thì không xem được, dù cấp mật cao', () => {
  assert.equal(canViewTask(staffOutsideTask, buildTask()), false);
});

test('Nghiệm thu 2: Nhân viên là thành viên nhưng bị hạ cấp mật thì mất quyền xem ngay', () => {
  const demotedStaff = { ...staffInTask, clearance: 1 };
  assert.equal(canViewTask(demotedStaff, buildTask()), false);
});

test('Nhân viên chưa thấy nhiệm vụ đang chờ blockchain xác nhận', () => {
  assert.equal(canViewTask(staffInTask, buildTask({ status: 'PENDING_CHAIN' })), false);
});

test('Nhiệm vụ đã kết thúc: Nhân viên chỉ thấy bản tóm tắt, Lãnh đạo vẫn thấy đủ (BR-07)', () => {
  for (const closedStatus of ['COMPLETED', 'CANCELLED']) {
    const closedTask = buildTask({ status: closedStatus });
    assert.equal(seesOnlyClosedSummary(staffInTask, closedTask), true, closedStatus);
    assert.equal(seesOnlyClosedSummary(leaderA, closedTask), false, closedStatus);
  }
  assert.equal(seesOnlyClosedSummary(staffInTask, buildTask({ status: 'SUBMITTED' })), false);
});
