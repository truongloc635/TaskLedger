// Test phần nhiệm vụ KHÔNG cần MySQL (GĐ1c microservice): luật ở domain và use case chạy với port giả.
// Nhờ use case nhận phụ thuộc qua tham số (makeXxxService(deps)), test thay database, realtime,
// danh bạ bằng object tự viết, chạy trong vài mili giây.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ROLE } from '@taskledger/shared';
import { ERROR_KIND } from '../src/platform/errors.js';
import {
  assertCanAct,
  assertCanCreateTask,
  assertEligibleMember,
  notificationRecipients,
  overdueRecipients,
} from '../src/task/domain/taskRules.js';
import { makeTaskAccess } from '../src/task/application/taskAccess.js';
import { makeTaskService } from '../src/task/application/taskService.js';
import { makeOverdueService } from '../src/task/application/overdueService.js';
import { makeChatService } from '../src/task/application/chatService.js';
import { signingKeyAt } from '../src/task/domain/signingKeys.js';

const TASK_ID = '11111111-1111-4111-8111-111111111111';
const leader = { id: 'leader-1', role: ROLE.LEADER, clearance: 2 };
const submitter = { id: 'staff-1', role: ROLE.STAFF, clearance: 2 };
const outsider = { id: 'staff-9', role: ROLE.STAFF, clearance: 3 };
const taskOf = (status = 'ASSIGNED') => ({
  id: TASK_ID,
  leader_id: leader.id,
  submitter_id: submitter.id,
  classification: 1,
  status,
  memberIds: [submitter.id, 'staff-2'],
});

/** Bắt lỗi appError, trả { kind, code } để so cho gọn. */
function errorOf(fn) {
  try {
    fn();
  } catch (error) {
    return { kind: error.kind, code: error.code };
  }
  return null;
}

test('assertCanAct: thứ tự không tìm thấy → không có quyền → sai trạng thái', () => {
  // Người ngoài: dù hành động và trạng thái thế nào cũng chỉ thấy "không tìm thấy"
  assert.deepEqual(
    errorOf(() => assertCanAct(outsider, taskOf('SUBMITTED'), 'complete')),
    {
      kind: ERROR_KIND.NOT_FOUND,
      code: 'NOT_FOUND',
    },
  );
  // Thành viên nhưng không phải Lãnh đạo: "không có quyền"
  assert.deepEqual(
    errorOf(() => assertCanAct(submitter, taskOf('SUBMITTED'), 'complete')),
    {
      kind: ERROR_KIND.FORBIDDEN,
      code: 'FORBIDDEN',
    },
  );
  // Đúng vai, sai trạng thái: xung đột
  assert.deepEqual(
    errorOf(() => assertCanAct(leader, taskOf('ASSIGNED'), 'complete')),
    {
      kind: ERROR_KIND.CONFLICT,
      code: 'INVALID_STATE',
    },
  );
  assert.equal(
    errorOf(() => assertCanAct(submitter, taskOf('ASSIGNED'), 'accept')),
    null,
  );
});

test('assertCanCreateTask: cấp mật không vượt người giao, hạn chót cách ít nhất 1 giờ', () => {
  const now = 1_000_000;
  assert.equal(
    errorOf(() => assertCanCreateTask({ classification: 3, deadline: now + 7200 }, leader, now)).code,
    'CLASSIFICATION_TOO_HIGH',
  );
  assert.equal(
    errorOf(() => assertCanCreateTask({ classification: 2, deadline: now + 60 }, leader, now)).code,
    'DEADLINE_TOO_SOON',
  );
  assert.equal(
    errorOf(() => assertCanCreateTask({ classification: 2, deadline: now + 3600 }, leader, now)),
    null,
  );
});

test('assertEligibleMember: Nhân viên ACTIVE, có khóa, đủ cấp mật; báo đúng số thứ tự', () => {
  const ok = { role: ROLE.STAFF, status: 'ACTIVE', clearance: 2, has_keys: true };
  assert.equal(
    errorOf(() => assertEligibleMember(ok, 1, 2)),
    null,
  );
  for (const [candidate, hint] of [
    [null, 'không phải nhân viên'],
    [{ ...ok, role: ROLE.LEADER }, 'không phải nhân viên'],
    [{ ...ok, status: 'DISABLED' }, 'không phải nhân viên'],
    [{ ...ok, has_keys: false }, 'chưa tạo khóa'],
    [{ ...ok, clearance: 1 }, 'không đủ cấp mật'],
  ]) {
    try {
      assertEligibleMember(candidate, 3, 2);
      assert.fail('phải ném lỗi');
    } catch (error) {
      assert.equal(error.code, 'INVALID_MEMBER');
      assert.match(error.message, /Thành viên thứ 3/);
      assert.match(error.message, new RegExp(hint));
    }
  }
});

test('Người nhận thông báo: nộp bài báo Lãnh đạo, làm lại báo thành viên, nhận việc không báo ai', () => {
  const task = taskOf();
  assert.deepEqual(notificationRecipients(task, 'submit'), { kind: 'SUBMITTED', recipientIds: [leader.id] });
  assert.deepEqual(notificationRecipients(task, 'rework'), { kind: 'REWORK', recipientIds: task.memberIds });
  assert.deepEqual(notificationRecipients(task, 'create'), {
    kind: 'ASSIGNED',
    recipientIds: task.memberIds,
  });
  assert.deepEqual(notificationRecipients(task, 'accept'), { kind: null, recipientIds: [] });
  assert.deepEqual(overdueRecipients(task), [leader.id, ...task.memberIds]);
});

test('taskAccess: id sai định dạng thì "không tìm thấy" mà không hỏi database', async () => {
  let asked = 0;
  const access = makeTaskAccess({ tasks: { findTaskForPolicy: async () => (asked++, taskOf()) } });
  await assert.rejects(access.loadVisibleTask(leader, 'không-phải-uuid'), { code: 'NOT_FOUND' });
  assert.equal(asked, 0);
  assert.equal((await access.loadVisibleTask(leader, TASK_ID)).id, TASK_ID);
});

test('taskService.close: đóng nhiệm vụ lỗi thì mở lại phòng chat', async () => {
  const calls = [];
  const realtime = {
    computeChatDigest: async taskId => (
      calls.push(['lock', taskId]),
      { chatDigest: '0x' + '0'.repeat(64), chatCount: 0 }
    ),
    unlockChat: taskId => calls.push(['unlock', taskId]),
  };
  const runner = {
    runTaskAction: async () => {
      throw Object.assign(new Error('giả lập'), { code: 'INVALID_STATE' });
    },
  };
  const service = makeTaskService({ realtime, runner, access: {} });
  await assert.rejects(service.close(leader, taskOf('SUBMITTED'), 'complete', { signature: {} }), {
    code: 'INVALID_STATE',
  });
  assert.deepEqual(calls, [
    ['lock', TASK_ID],
    ['unlock', TASK_ID],
  ]);
});

test('overdueService: chỉ báo nhiệm vụ giành được cờ, báo Lãnh đạo và mọi thành viên', async () => {
  const notified = [];
  const service = makeOverdueService({
    tasks: {
      findOverdueTasks: async () => [{ id: 'won' }, { id: 'lost' }],
      claimOverdueNotification: async taskId => taskId === 'won',
      findTaskForPolicy: async taskId => ({ ...taskOf(), id: taskId }),
    },
    realtime: { notifyUser: async (userId, notification) => notified.push([userId, notification.taskId]) },
  });
  assert.equal(await service.runOverdueCheck(), 1);
  assert.deepEqual(notified, [
    [leader.id, 'won'],
    [submitter.id, 'won'],
    ['staff-2', 'won'],
  ]);
});

// ---------- GĐ1d: thông tin người dùng lấy từ danh bạ, không JOIN bảng users ----------

test('signingKeyAt: dòng ghi trước lúc thôi dùng khóa thì dùng khóa cũ, sau đó dùng khóa hiện tại', () => {
  const at = iso => new Date(iso);
  const history = {
    current: { kid: 'khóa-3' },
    retired: [
      { signingPublicKey: { kid: 'khóa-1' }, retiredAt: at('2026-01-10T00:00:00.000Z') },
      { signingPublicKey: { kid: 'khóa-2' }, retiredAt: at('2026-02-10T00:00:00.000Z') },
    ],
  };
  assert.deepEqual(signingKeyAt(history, at('2026-01-01T00:00:00.000Z')), { kid: 'khóa-1' });
  assert.deepEqual(signingKeyAt(history, at('2026-01-20T00:00:00.000Z')), { kid: 'khóa-2' });
  assert.deepEqual(signingKeyAt(history, at('2026-03-01T00:00:00.000Z')), { kid: 'khóa-3' });
  // Đúng lúc thôi dùng thì không còn là khóa cũ (so sánh "sau", như SQL cũ dùng >)
  assert.deepEqual(signingKeyAt(history, at('2026-02-10T00:00:00.000Z')), { kid: 'khóa-3' });
  // Khóa cũ không có khóa ký (tạo trước GĐ6): lấy khóa hiện tại, như COALESCE của SQL cũ
  const withoutSigningKey = {
    current: { kid: 'mới' },
    retired: [{ signingPublicKey: null, retiredAt: at('2026-05-01T00:00:00.000Z') }],
  };
  assert.deepEqual(signingKeyAt(withoutSigningKey, at('2026-04-01T00:00:00.000Z')), { kid: 'mới' });
  assert.equal(signingKeyAt(undefined, new Date()), null);
});

test('chatService: người trong phòng và tên người gửi lấy từ danh bạ, hỏi một lần cho cả danh sách', async () => {
  const askedFor = [];
  const directory = {
    findAccessProfile: async () => ({ ...submitter, status: 'ACTIVE' }),
    findDisplayNames: async userIds => {
      askedFor.push(userIds);
      return new Map([
        [leader.id, 'Lãnh đạo'],
        [submitter.id, 'Người nộp'],
      ]); // 'staff-2' coi như không còn tài khoản
    },
  };
  const messages = {
    findMessagePage: async () => ({
      rows: [
        { id: 'm2', sender_id: submitter.id },
        { id: 'm1', sender_id: 'staff-2' },
      ],
      hasMore: false,
    }),
  };
  const service = makeChatService({
    tasks: { findTaskForPolicy: async () => taskOf() },
    messages,
    directory,
  });

  const decision = await service.authorizeJoin(submitter.id, TASK_ID);
  assert.deepEqual(await decision.loadParticipants(), [
    { id: leader.id, name: 'Lãnh đạo' },
    { id: submitter.id, name: 'Người nộp' },
  ]);

  const page = await service.historyPage(TASK_ID, null);
  assert.deepEqual(
    page.rows.map(row => [row.id, row.sender_name]),
    [
      ['m1', null],
      ['m2', 'Người nộp'],
    ],
  ); // cũ trước mới sau
  assert.equal(askedFor.length, 2); // một lần cho phòng, một lần cho cả trang lịch sử
});
