// Test máy trạng thái dùng chung (A GĐ4). Hàm thuần nên chạy không cần database hay trình duyệt.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  TASK_STATUS,
  TASK_ACTIONS,
  TASK_ACTION_RULES,
  INITIAL_TASK_STATUS,
  isActionAllowedInStatus,
  nextStatusAfter,
  roleInTask,
  availableActions,
} from '../src/index.js';

const LEADER = { isLeader: true, isMember: false, isSubmitter: false };
const SUBMITTER = { isLeader: false, isMember: true, isSubmitter: true };
const MEMBER = { isLeader: false, isMember: true, isSubmitter: false };
const OUTSIDER = { isLeader: false, isMember: false, isSubmitter: false };

test('bảng có đúng 6 hành động T2 đến T7, khớp danh sách TASK_ACTIONS (trừ create)', () => {
  assert.deepEqual(
    Object.keys(TASK_ACTION_RULES),
    TASK_ACTIONS.filter(action => action !== 'create'),
  );
  assert.equal(INITIAL_TASK_STATUS, TASK_STATUS.ASSIGNED);
});

test('đi hết vòng đời: giao, nhận, nộp, làm lại, nộp lại, hoàn thành', () => {
  let status = INITIAL_TASK_STATUS;
  for (const action of ['accept', 'submit', 'rework', 'submit', 'complete'])
    status = nextStatusAfter(status, action);
  assert.equal(status, TASK_STATUS.COMPLETED);
});

test('phản hồi (T3) không đổi trạng thái (BR-04)', () => {
  assert.equal(nextStatusAfter(TASK_STATUS.ASSIGNED, 'feedback'), TASK_STATUS.ASSIGNED);
  assert.equal(nextStatusAfter(TASK_STATUS.IN_PROGRESS, 'feedback'), TASK_STATUS.IN_PROGRESS);
});

test('sai trạng thái thì không cho, và nextStatusAfter ném lỗi chứ không đoán', () => {
  assert.equal(isActionAllowedInStatus(TASK_STATUS.ASSIGNED, 'submit'), false); // chưa nhận đã nộp
  assert.equal(isActionAllowedInStatus(TASK_STATUS.COMPLETED, 'cancel'), false); // đã đóng thì hết
  assert.equal(isActionAllowedInStatus(TASK_STATUS.IN_PROGRESS, 'xoa-nhiem-vu'), false); // hành động lạ
  assert.throws(() => nextStatusAfter(TASK_STATUS.ASSIGNED, 'complete'));
});

test('roleInTask: Người nộp phải là thành viên; Lãnh đạo không phải thành viên', () => {
  const task = { leaderId: 'L', submitterId: 'S', memberIds: ['S', 'M'] };
  assert.deepEqual(roleInTask({ ...task, userId: 'S' }), SUBMITTER);
  assert.deepEqual(roleInTask({ ...task, userId: 'M' }), MEMBER);
  assert.deepEqual(roleInTask({ ...task, userId: 'L' }), LEADER);
  // Dữ liệu hỏng: submitterId trỏ tới người ngoài danh sách thì vẫn KHÔNG được coi là Người nộp.
  assert.equal(roleInTask({ ...task, submitterId: 'X', userId: 'X' }).isSubmitter, false);
});

test('availableActions: mỗi vai thấy đúng nút theo trạng thái', () => {
  assert.deepEqual(availableActions(TASK_STATUS.ASSIGNED, SUBMITTER), ['accept', 'feedback']);
  assert.deepEqual(availableActions(TASK_STATUS.ASSIGNED, MEMBER), ['feedback']);
  assert.deepEqual(availableActions(TASK_STATUS.ASSIGNED, LEADER), ['cancel']);
  assert.deepEqual(availableActions(TASK_STATUS.IN_PROGRESS, SUBMITTER), ['feedback', 'submit']);
  assert.deepEqual(availableActions(TASK_STATUS.SUBMITTED, LEADER), ['rework', 'complete', 'cancel']);
  assert.deepEqual(availableActions(TASK_STATUS.SUBMITTED, SUBMITTER), []); // chờ Lãnh đạo duyệt
  assert.deepEqual(availableActions(TASK_STATUS.IN_PROGRESS, OUTSIDER), []);
  assert.deepEqual(availableActions(TASK_STATUS.COMPLETED, LEADER), []);
  assert.deepEqual(availableActions(TASK_STATUS.CANCELLED, SUBMITTER), []);
});
