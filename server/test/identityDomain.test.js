// Kiểm thử lớp domain và application của identity (GĐ1b microservice) KHÔNG CẦN MySQL.
//
// Đây là lợi ích chính của việc chia lớp: luật nghiệp vụ (domain) là hàm thuần, use case (application)
// chỉ gọi port, nên test được bằng dữ liệu tự dựng và port giả, chạy trong vài mili giây.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { LIMITS } from '@taskledger/shared';
import { planAccountChange, roleClearanceProblem, setupStatus } from '../src/identity/domain/user.js';
import { failureOutcome, lockState, LOCK_MS } from '../src/identity/domain/lockout.js';
import { assertValidKeyPair } from '../src/identity/domain/keys.js';
import { generateTempPassword, TEMP_PASSWORD_LENGTH } from '../src/identity/domain/tempPassword.js';
import { makeAuthService } from '../src/identity/application/authService.js';
import { makeAdminService } from '../src/identity/application/adminService.js';

const ADMIN_ID = '11111111-1111-4111-8111-111111111111';
const STAFF_ID = '22222222-2222-4222-8222-222222222222';
const staff = (fields = {}) => ({
  id: STAFF_ID,
  username: 'nv01',
  role: 'STAFF',
  clearance: 3,
  status: 'ACTIVE',
  ...fields,
});

// ---------- domain/user.js ----------

test('roleClearanceProblem: Quản trị viên không có cấp mật, vai trò khác bắt buộc có', () => {
  assert.equal(roleClearanceProblem('ADMIN', null), null);
  assert.match(roleClearanceProblem('ADMIN', 2), /không có cấp mật/);
  assert.match(roleClearanceProblem('STAFF', null), /phải có cấp mật/);
  assert.equal(roleClearanceProblem('LEADER', 1), null);
});

test('planAccountChange: hạ cấp mật được đánh dấu để còn hỏi phần nhiệm vụ (M02-R12)', () => {
  const plan = planAccountChange(staff(), { clearance: 1 }, ADMIN_ID);
  assert.deepEqual(plan.changedFields, ['CLEARANCE']);
  assert.equal(plan.isLoweringClearance, true);
  assert.equal(plan.newLevel, 1);
  // Nâng cấp mật thì không cần hỏi
  assert.equal(
    planAccountChange(staff({ clearance: 1 }), { clearance: 3 }, ADMIN_ID).isLoweringClearance,
    false,
  );
  // STAFF thành ADMIN: cấp mật coi như 0, tức là hạ
  const toAdmin = planAccountChange(staff(), { role: 'ADMIN' }, ADMIN_ID);
  assert.equal(toAdmin.clearance, null);
  assert.equal(toAdmin.isLoweringClearance, true);
  assert.equal(toAdmin.isRoleChanged, true);
});

test('planAccountChange: không tự đổi vai trò/trạng thái, LOCKED phải dùng mở khóa', () => {
  assert.throws(
    () =>
      planAccountChange(
        staff({ id: ADMIN_ID, role: 'ADMIN', clearance: null }),
        { status: 'DISABLED' },
        ADMIN_ID,
      ),
    { code: 'CANNOT_CHANGE_SELF', kind: 'CONFLICT' },
  );
  assert.throws(() => planAccountChange(staff({ status: 'LOCKED' }), { status: 'ACTIVE' }, ADMIN_ID), {
    code: 'USE_UNLOCK',
  });
  assert.throws(
    () => planAccountChange(staff({ role: 'ADMIN', clearance: null }), { role: 'STAFF' }, ADMIN_ID),
    {
      code: 'VALIDATION',
      kind: 'INVALID',
    },
  );
});

test('planAccountChange: vô hiệu hóa lần đầu được đánh dấu để kết thúc phiên (M02-R13)', () => {
  assert.equal(planAccountChange(staff(), { status: 'DISABLED' }, ADMIN_ID).isNewlyDisabled, true);
  assert.equal(
    planAccountChange(staff({ status: 'DISABLED' }), { status: 'DISABLED' }, ADMIN_ID).isNewlyDisabled,
    false,
  );
});

test('setupStatus: xong thiết lập khi đã đổi mật khẩu tạm và đã bật 2FA', () => {
  assert.equal(setupStatus({ must_change_password: 1, totp_enabled: 0 }).done, false);
  assert.equal(setupStatus({ must_change_password: 0, totp_enabled: 1 }).done, true);
});

// ---------- domain/lockout.js ----------

test('failureOutcome: sai lần thứ 5 khóa tạm, lần khóa thứ 3 khóa hẳn', () => {
  const now = Date.now();
  const row = { status: 'ACTIVE', lock_until: null, failed_login_count: 0, lock_count: 0 };

  const first = failureOutcome(row, now);
  assert.deepEqual(first, { changes: { failed_login_count: 1 }, state: null });

  const fifth = failureOutcome({ ...row, failed_login_count: LIMITS.LOGIN_FAIL_LOCK - 1 }, now);
  assert.equal(fifth.changes.failed_login_count, 0);
  assert.equal(fifth.changes.lock_count, 1);
  assert.equal(fifth.changes.lock_until.getTime(), now + LOCK_MS);
  assert.deepEqual(fifth.state, { permanent: false, retryAfterSec: LOCK_MS / 1000, justLocked: true });

  const third = failureOutcome(
    { ...row, failed_login_count: LIMITS.LOGIN_FAIL_LOCK - 1, lock_count: LIMITS.LOCKS_BEFORE_PERMANENT - 1 },
    now,
  );
  assert.equal(third.changes.status, 'LOCKED');
  assert.deepEqual(third.state, { permanent: true, justLocked: true });
});

test('failureOutcome: đang bị khóa thì không đếm thêm', () => {
  const now = Date.now();
  const locked = {
    status: 'ACTIVE',
    lock_until: new Date(now + 60_000),
    failed_login_count: 0,
    lock_count: 1,
  };
  const outcome = failureOutcome(locked, now);
  assert.equal(outcome.changes, null);
  assert.deepEqual(outcome.state, lockState(locked, now));
});

// ---------- domain/keys.js, tempPassword.js ----------

const jwkOf = () => {
  const { x, y } = generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ format: 'jwk' });
  return { kty: 'EC', crv: 'P-256', x, y };
};

test('assertValidKeyPair: điểm phải nằm trên đường cong, khóa ký phải khác khóa mã hóa', () => {
  const encryption = jwkOf();
  assert.doesNotThrow(() => assertValidKeyPair(encryption, jwkOf()));
  assert.throws(() => assertValidKeyPair(encryption, encryption), { code: 'SAME_KEY' });
  const offCurve = { ...encryption, y: encryption.x };
  assert.throws(() => assertValidKeyPair(offCurve, jwkOf()), { code: 'INVALID_PUBLIC_KEY' });
});

test('generateTempPassword: đủ độ dài, không chứa username', () => {
  const password = generateTempPassword('nguyenvana');
  assert.equal(password.length, TEMP_PASSWORD_LENGTH);
  assert.ok(!password.toLowerCase().includes('nguyenvana'));
});

// ---------- application: use case chạy với port GIẢ ----------

/** Port ghi nhật ký giả: chỉ nhớ các sự kiện đã ghi. */
function fakeAccessLog() {
  const events = [];
  return { events, recordAccess: async (event, who) => void events.push([event, who.targetId ?? null]) };
}

test('authService.login: sai mật khẩu lần thứ 5 thì báo khóa và ghi ACCOUNT_LOCKED (port giả)', async () => {
  const row = {
    id: STAFF_ID,
    username: 'nv01',
    status: 'ACTIVE',
    lock_until: null,
    failed_login_count: 4,
    lock_count: 0,
  };
  const accessLog = fakeAccessLog();
  const auth = makeAuthService({
    users: {
      findByUsername: async () => row,
      // Repository thật khóa dòng rồi gọi hàm quyết định; bản giả gọi thẳng trên dòng đang có
      recordLoginFailure: async (_id, decide) => decide(row).state,
    },
    passwords: { verifyPassword: async () => false },
    accessLog,
  });

  await assert.rejects(auth.login({ username: 'nv01', password: 'sai' }, {}), {
    code: 'ACCOUNT_LOCKED',
    kind: 'LOCKED',
  });
  assert.deepEqual(accessLog.events, [
    ['LOGIN_FAIL', 'BAD_PASSWORD'],
    ['ACCOUNT_LOCKED', null],
  ]);
});

test('adminService.updateUser: còn nhiệm vụ mật cao hơn thì không hạ cấp mật, không ghi gì (port giả)', async () => {
  const updates = [];
  const admin = makeAdminService({
    users: {
      findAdminView: async () => staff(),
      updateRoleClearanceStatus: async (...args) => void updates.push(args),
    },
    // Phần nhiệm vụ trả lời "còn một nhiệm vụ cấp 3 chưa đóng"
    taskContext: { findOpenTasksAbove: async () => [{ id: 't1', classification: 3, status: 'IN_PROGRESS' }] },
    accessLog: fakeAccessLog(),
  });

  await assert.rejects(
    admin.updateUser(STAFF_ID, { clearance: 1 }, { id: ADMIN_ID, username: 'admin' }, {}),
    err => err.code === 'OPEN_TASKS_ABOVE_CLEARANCE' && err.extra.tasks.length === 1,
  );
  assert.equal(updates.length, 0);
});
