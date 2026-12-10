// Kiểm thử API nhiệm vụ (gói M05). Chạy trên MySQL thật; MySQL chưa chạy thì các test bị bỏ qua.
// Tài khoản thử có tiền tố "m05x_" và bị xóa hết sau khi chạy xong.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes, generateKeyPairSync } from 'node:crypto';
import request from 'supertest';
import { computeFormHash } from '@taskledger/shared';
import { testApp as app } from './helpers.js';
import { pool, ping, query } from '../src/db/pool.js';
import { provider } from '../src/chain/provider.js';
import { createSession } from '../src/auth/session.js';

const isDatabaseUp = await ping();
const skip = !isDatabaseUp && 'MySQL chưa chạy';
const RUN_ID = Date.now().toString(36); // mỗi lần chạy một mã riêng, tránh trùng username
let userCounter = 0;

after(async () => {
  if (isDatabaseUp) {
    // Thứ tự xóa theo khóa ngoại: nhiệm vụ (task_members tự xóa theo, ON DELETE CASCADE) -> file
    // đính kèm -> tài khoản. Xóa tài khoản trước thì khóa ngoại chặn lại.
    await query('DELETE FROM tasks WHERE leader_id IN (SELECT id FROM users WHERE username LIKE ?)', [
      'm05x\\_%',
    ]);
    await query('DELETE FROM attachments WHERE owner_id IN (SELECT id FROM users WHERE username LIKE ?)', [
      'm05x\\_%',
    ]);
    await query('DELETE FROM users WHERE username LIKE ?', ['m05x\\_%']);
  }
  provider.destroy();
  await pool.end();
});

// ---------- Tiện ích tạo dữ liệu thử ----------

const randomWallet = () => '0x' + randomBytes(20).toString('hex');

/**
 * Tạo tài khoản đã xong thiết lập (coi như đã đổi mật khẩu tạm và bật 2FA), có ví, rồi tạo sẵn phiên
 * đăng nhập, để test đi thẳng vào API nhiệm vụ mà không phải đăng nhập 2 bước mỗi lần.
 */
async function createTestUser({ role = 'STAFF', clearance = 1, status = 'ACTIVE', hasWallet = true } = {}) {
  const user = {
    id: randomUUID(),
    username: `m05x_${RUN_ID}${userCounter++}`,
    role,
    wallet: hasWallet ? randomWallet() : null,
  };
  await query(
    "INSERT INTO users (id, username, display_name, password_hash, must_change_password, totp_enabled, role, clearance, status, wallet_address) VALUES (?, ?, 'Người thử nhiệm vụ', 'chua-dung-toi', FALSE, TRUE, ?, ?, ?, ?)",
    [user.id, user.username, role, clearance, status, user.wallet],
  );
  const session = await createSession(user.id);
  user.cookie = `tl_at=${session.access}`;
  return user;
}

const createLeader = (clearance = 3) => createTestUser({ role: 'LEADER', clearance });

const base64OfLength = byteLength => randomBytes(byteLength).toString('base64');

/** Bản mã AES-GCM giả nhưng ĐÚNG ĐỊNH DẠNG: iv 12 byte, ct có ít nhất 16 byte tag. */
const fakeCiphertext = (plainBytes = 20) => ({ ct: base64OfLength(plainBytes + 16), iv: base64OfLength(12) });

/** Khóa công khai P-256 thật (dạng JWK) để làm ephPub, giống trình duyệt tạo ra. */
function fakeEphemeralPublicKey() {
  const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const { kty, crv, x, y } = publicKey.export({ format: 'jwk' });
  return { kty, crv, x, y };
}

/** Khóa nhiệm vụ (32 byte) đã bọc: ct = 32 byte khóa + 16 byte tag. */
const fakeKeyWrap = () => ({
  ct: base64OfLength(48),
  iv: base64OfLength(12),
  ephPub: fakeEphemeralPublicKey(),
});

const secondsFromNow = seconds => Math.floor(Date.now() / 1000) + seconds;

function buildTaskBody({ staffUsers, submitter = staffUsers[0], classification = 1 }) {
  return {
    id: randomUUID(),
    classification,
    encTitle: fakeCiphertext(),
    encDescription: fakeCiphertext(200),
    deadline: secondsFromNow(24 * 3600), // hạn chót: 1 ngày sau
    submitterId: submitter.id,
    leaderKeyWrap: fakeKeyWrap(),
    members: staffUsers.map(staffUser => ({ userId: staffUser.id, keyWrap: fakeKeyWrap() })),
  };
}

async function createTaskFormAttachment(ownerUser) {
  const attachment = { id: randomUUID(), sha256: '0x' + randomBytes(32).toString('hex') };
  await query(
    "INSERT INTO attachments (id, owner_id, purpose, storage_key, enc_meta, size_bytes, sha256) VALUES (?, ?, 'TASK_FORM', ?, ?, 100, ?)",
    [
      attachment.id,
      ownerUser.id,
      randomBytes(32).toString('hex'),
      JSON.stringify(fakeCiphertext()),
      attachment.sha256,
    ],
  );
  return attachment;
}

const postTask = (user, body) => request(app).post('/api/v1/tasks').set('Cookie', user.cookie).send(body);
const getTask = (user, taskId) => request(app).get(`/api/v1/tasks/${taskId}`).set('Cookie', user.cookie);

/** Đếm số dòng của nhiệm vụ trong tasks và task_members: kiểm tra "không để lại rác". */
async function countSavedRows(taskId) {
  const [taskCount] = await query('SELECT COUNT(*) AS total FROM tasks WHERE id = ?', [taskId]);
  const [memberCount] = await query('SELECT COUNT(*) AS total FROM task_members WHERE task_id = ?', [taskId]);
  return { tasks: Number(taskCount.total), members: Number(memberCount.total) };
}

// ---------- GĐ1: tạo và xem nhiệm vụ ----------

test('Lãnh đạo tạo nhiệm vụ: 201, chờ blockchain xác nhận, có tham số gọi contract', { skip }, async () => {
  const leaderUser = await createLeader();
  const staffUser = await createTestUser();
  const taskBody = buildTaskBody({ staffUsers: [staffUser] });

  const response = await postTask(leaderUser, taskBody);

  assert.equal(response.status, 201);
  assert.equal(response.body.status, 'PENDING_CHAIN');
  assert.match(response.body.formHash, /^0x[0-9a-f]{64}$/);
  assert.deepEqual(response.body.createTaskArgs.members, [staffUser.wallet]);
  assert.equal(response.body.createTaskArgs.submitter, staffUser.wallet);
  assert.equal(response.body.createTaskArgs.deadline, taskBody.deadline);
});

test('Đọc lại nhiệm vụ vừa tạo: đủ bản mã và thành viên', { skip }, async () => {
  const leaderUser = await createLeader();
  const staffUser = await createTestUser();
  const taskBody = buildTaskBody({ staffUsers: [staffUser] });
  await postTask(leaderUser, taskBody);

  const response = await getTask(leaderUser, taskBody.id);

  assert.equal(response.status, 200);
  assert.equal(response.body.leaderId, leaderUser.id); // lấy từ phiên, không phải từ body
  assert.deepEqual(response.body.encTitle, taskBody.encTitle); // lưu nguyên bản mã
  assert.equal(response.body.members.length, 1);
  assert.equal(response.body.members[0].userId, staffUser.id);
});

test('Nhân viên không được tạo nhiệm vụ: 403', { skip }, async () => {
  const staffUser = await createTestUser();

  const response = await postTask(staffUser, buildTaskBody({ staffUsers: [staffUser] }));

  assert.equal(response.status, 403);
});

test('Nhiệm vụ không tồn tại: 404', { skip }, async () => {
  const leaderUser = await createLeader();

  const response = await getTask(leaderUser, randomUUID());

  assert.equal(response.status, 404);
});

test('Chưa đăng nhập: 401', async () => {
  const response = await request(app).get(`/api/v1/tasks/${randomUUID()}`);

  assert.equal(response.status, 401);
});

// ---------- GĐ2: kiểm tra dữ liệu, transaction, formHash ----------

test('formHash server lưu đúng bằng formHash tự tính lại từ cùng dữ liệu', { skip }, async () => {
  const leaderUser = await createLeader();
  const staffUsers = [await createTestUser(), await createTestUser()];
  const attachment = await createTaskFormAttachment(leaderUser);
  const taskBody = {
    ...buildTaskBody({ staffUsers, submitter: staffUsers[1] }),
    attachmentIds: [attachment.id],
  };

  const response = await postTask(leaderUser, taskBody);

  // Tính lại như trình duyệt sẽ làm khi "xác minh toàn vẹn": phải ra đúng hash server trả về.
  const expectedFormHash = await computeFormHash({
    encTitle: taskBody.encTitle,
    encDescription: taskBody.encDescription,
    attachmentHashes: [attachment.sha256],
    classification: taskBody.classification,
    deadlineSeconds: taskBody.deadline,
    memberWallets: staffUsers.map(staffUser => staffUser.wallet),
    submitterWallet: staffUsers[1].wallet,
  });
  assert.equal(response.status, 201);
  assert.equal(response.body.formHash, expectedFormHash);
  const [savedTask] = await query('SELECT form_hash FROM tasks WHERE id = ?', [taskBody.id]);
  assert.equal(savedTask.form_hash, expectedFormHash);
  const [savedAttachment] = await query('SELECT task_id FROM attachments WHERE id = ?', [attachment.id]);
  assert.equal(savedAttachment.task_id, taskBody.id); // file đã được gắn vào nhiệm vụ
});

test('Dữ liệu sai hình thức: 400', { skip }, async () => {
  const leaderUser = await createLeader();
  const staffUser = await createTestUser();
  const validBody = buildTaskBody({ staffUsers: [staffUser] });
  const tooManyMembers = Array.from({ length: 11 }, () => ({ userId: randomUUID(), keyWrap: fakeKeyWrap() }));

  const invalidBodies = {
    'id không phải UUID v4': { ...validBody, id: "' OR 1=1 --" },
    'tiêu đề quá 1 KB': { ...validBody, encTitle: fakeCiphertext(1025) },
    'không có thành viên': { ...validBody, members: [] },
    'quá 10 thành viên': { ...validBody, members: tooManyMembers },
    'người nộp không thuộc thành viên': { ...validBody, submitterId: randomUUID() },
    'trùng thành viên': { ...validBody, members: [validBody.members[0], validBody.members[0]] },
    'có trường lạ': { ...validBody, status: 'COMPLETED' },
  };

  for (const [caseName, invalidBody] of Object.entries(invalidBodies)) {
    const response = await postTask(leaderUser, invalidBody);
    assert.equal(response.status, 400, caseName);
  }
});

test('Cấp mật nhiệm vụ cao hơn cấp mật của Lãnh đạo: 400', { skip }, async () => {
  const leaderUser = await createLeader(1);
  const staffUser = await createTestUser({ clearance: 3 });

  const response = await postTask(leaderUser, buildTaskBody({ staffUsers: [staffUser], classification: 2 }));

  assert.equal(response.status, 400);
  assert.equal(response.body.error.code, 'CLASSIFICATION_TOO_HIGH');
});

test('Hạn chót chưa đủ 1 giờ: 400', { skip }, async () => {
  const leaderUser = await createLeader();
  const staffUser = await createTestUser();
  const taskBody = { ...buildTaskBody({ staffUsers: [staffUser] }), deadline: secondsFromNow(30 * 60) };

  const response = await postTask(leaderUser, taskBody);

  assert.equal(response.body.error.code, 'DEADLINE_TOO_SOON');
});

test('Thành viên không hợp lệ (thiếu cấp mật, chưa có ví, bị khóa, là Lãnh đạo): 400', { skip }, async () => {
  const leaderUser = await createLeader();
  const invalidMembers = {
    'thiếu cấp mật': await createTestUser({ clearance: 1 }),
    'chưa có ví': await createTestUser({ clearance: 3, hasWallet: false }),
    'bị khóa': await createTestUser({ clearance: 3, status: 'LOCKED' }),
    'là Lãnh đạo': await createLeader(),
  };

  for (const [caseName, invalidMember] of Object.entries(invalidMembers)) {
    const response = await postTask(
      leaderUser,
      buildTaskBody({ staffUsers: [invalidMember], classification: 3 }),
    );
    assert.equal(response.body.error?.code, 'INVALID_MEMBER', caseName);
  }
});

test('Nghiệm thu 6: thành viên thứ 3 không hợp lệ thì không để lại dòng nào', { skip }, async () => {
  const leaderUser = await createLeader();
  const staffUsers = [
    await createTestUser({ clearance: 2 }),
    await createTestUser({ clearance: 2 }),
    await createTestUser({ clearance: 1 }), // người thứ 3 thiếu cấp mật cho nhiệm vụ cấp 2
  ];
  const taskBody = buildTaskBody({ staffUsers, classification: 2 });

  const response = await postTask(leaderUser, taskBody);

  assert.equal(response.status, 400);
  assert.match(response.body.error.message, /thứ 3/);
  assert.deepEqual(await countSavedRows(taskBody.id), { tasks: 0, members: 0 });
});

test(
  'Transaction: file đính kèm của người khác làm hỏng giữa chừng thì rollback toàn bộ',
  { skip },
  async () => {
    const leaderUser = await createLeader();
    const otherLeader = await createLeader();
    const staffUser = await createTestUser();
    const ownAttachment = await createTaskFormAttachment(leaderUser);
    const othersAttachment = await createTaskFormAttachment(otherLeader);
    const taskBody = {
      ...buildTaskBody({ staffUsers: [staffUser] }),
      attachmentIds: [ownAttachment.id, othersAttachment.id],
    };

    const response = await postTask(leaderUser, taskBody);

    assert.equal(response.body.error.code, 'INVALID_ATTACHMENT');
    assert.deepEqual(await countSavedRows(taskBody.id), { tasks: 0, members: 0 });
    // File hợp lệ ĐÃ bị khóa trong transaction nhưng chưa được gắn: rollback trả nó về như cũ.
    const [savedAttachment] = await query('SELECT task_id FROM attachments WHERE id = ?', [ownAttachment.id]);
    assert.equal(savedAttachment.task_id, null);
  },
);

test('Một file không gắn được vào hai nhiệm vụ', { skip }, async () => {
  const leaderUser = await createLeader();
  const staffUser = await createTestUser();
  const attachment = await createTaskFormAttachment(leaderUser);
  const firstTask = { ...buildTaskBody({ staffUsers: [staffUser] }), attachmentIds: [attachment.id] };
  const secondTask = { ...buildTaskBody({ staffUsers: [staffUser] }), attachmentIds: [attachment.id] };

  assert.equal((await postTask(leaderUser, firstTask)).status, 201);
  const secondResponse = await postTask(leaderUser, secondTask);

  assert.equal(secondResponse.body.error.code, 'INVALID_ATTACHMENT');
});

test('Gửi trùng id nhiệm vụ: 409', { skip }, async () => {
  const leaderUser = await createLeader();
  const staffUser = await createTestUser();
  const taskBody = buildTaskBody({ staffUsers: [staffUser] });

  assert.equal((await postTask(leaderUser, taskBody)).status, 201);
  const duplicateResponse = await postTask(leaderUser, taskBody);

  assert.equal(duplicateResponse.status, 409);
  assert.equal(duplicateResponse.body.error.code, 'TASK_ID_TAKEN');
});
