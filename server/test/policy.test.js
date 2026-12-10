// Kiểm thử policy.js (M05-R02). Hàm thuần nên KHÔNG cần MySQL: chạy được ở mọi máy.
// Mỗi test là một dòng trong bảng quyền R-ACL-01, R-ACL-02, R-ACL-06, BR-07.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  canViewTask,
  seesOnlyClosedSummary,
  canActOnTask,
  isActorFor,
  isAllowedInStatus,
  canViewSubmissions,
} from '../src/policy.js';

const leaderA = { id: 'leader-a', role: 'LEADER', clearance: 3 };
const leaderB = { id: 'leader-b', role: 'LEADER', clearance: 3 };
const admin = { id: 'admin', role: 'ADMIN', clearance: null };
const staffInTask = { id: 'staff-1', role: 'STAFF', clearance: 2 };
const staffOutsideTask = { id: 'staff-9', role: 'STAFF', clearance: 3 };

/** Nhiệm vụ cấp 2 (Tối mật) của Lãnh đạo A, thành viên là staff-1. */
const buildTask = (overrides = {}) => ({
  id: 'task-1',
  leader_id: 'leader-a',
  submitter_id: 'staff-1',
  classification: 2,
  status: 'IN_PROGRESS',
  memberIds: ['staff-1', 'staff-2'],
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

// ---------- GĐ5: ai được làm gì, ở trạng thái nào (bảng T2 đến T7) ----------

const otherMember = { id: 'staff-2', role: 'STAFF', clearance: 2 };

test('T4 nộp bài: chỉ Người nộp, chỉ khi IN_PROGRESS', () => {
  assert.equal(canActOnTask(staffInTask, buildTask({ status: 'IN_PROGRESS' }), 'submit'), true);
  assert.equal(isActorFor(otherMember, buildTask(), 'submit'), false); // thành viên nhưng không phải Người nộp
  assert.equal(isActorFor(leaderA, buildTask(), 'submit'), false); // Lãnh đạo không nộp hộ
  for (const status of ['ASSIGNED', 'SUBMITTED', 'COMPLETED', 'CANCELLED']) {
    assert.equal(isAllowedInStatus(buildTask({ status }), 'submit'), false, status);
  }
});

test('T3 báo không làm được: thành viên bất kỳ, khi ASSIGNED hoặc IN_PROGRESS', () => {
  for (const status of ['ASSIGNED', 'IN_PROGRESS']) {
    assert.equal(canActOnTask(otherMember, buildTask({ status }), 'feedback'), true, status);
  }
  assert.equal(canActOnTask(otherMember, buildTask({ status: 'SUBMITTED' }), 'feedback'), false);
  assert.equal(isActorFor(leaderA, buildTask(), 'feedback'), false);
});

test('T5, T6, T7: chỉ Lãnh đạo của nhiệm vụ, đúng trạng thái', () => {
  const submittedTask = buildTask({ status: 'SUBMITTED' });
  for (const action of ['rework', 'complete', 'cancel']) {
    assert.equal(canActOnTask(leaderA, submittedTask, action), true, action);
    assert.equal(canActOnTask(leaderB, submittedTask, action), false, action); // Lãnh đạo khác
    assert.equal(canActOnTask(staffInTask, submittedTask, action), false, action);
  }
  assert.equal(canActOnTask(leaderA, buildTask({ status: 'IN_PROGRESS' }), 'complete'), false);
  assert.equal(canActOnTask(leaderA, buildTask({ status: 'IN_PROGRESS' }), 'cancel'), true);
});

test('Nhiệm vụ đã kết thúc thì không ai làm được gì nữa (BR-08)', () => {
  for (const status of ['COMPLETED', 'CANCELLED']) {
    for (const action of ['accept', 'feedback', 'submit', 'rework', 'complete', 'cancel']) {
      assert.equal(isAllowedInStatus(buildTask({ status }), action), false, `${status} ${action}`);
    }
  }
});

test('Thành viên mất quyền xem (bị hạ cấp mật) thì cũng mất quyền hành động', () => {
  const demotedSubmitter = { ...staffInTask, clearance: 1 };
  assert.equal(canActOnTask(demotedSubmitter, buildTask({ status: 'IN_PROGRESS' }), 'submit'), false);
});

test('Hành động không có trong bảng thì luôn bị từ chối', () => {
  assert.equal(canActOnTask(leaderA, buildTask(), 'xoaNhiemVu'), false);
});

// ---------- GĐ7: ai được xem bài nộp ----------

test('Bài nộp: chỉ Lãnh đạo của nhiệm vụ; Người nộp, thành viên khác, Lãnh đạo khác đều không', () => {
  assert.equal(canViewSubmissions(leaderA, buildTask()), true);
  for (const viewer of [staffInTask, otherMember, leaderB, admin]) {
    assert.equal(canViewSubmissions(viewer, buildTask()), false, viewer.id);
  }
});
