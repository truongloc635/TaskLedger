// Kiểm thử API nhiệm vụ (gói M05). Chạy trên MySQL thật; MySQL chưa chạy thì các test bị bỏ qua.
// Tài khoản thử có tiền tố "m05x_" và bị xóa hết sau khi chạy xong.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes, generateKeyPairSync } from 'node:crypto';
import { unlink } from 'node:fs/promises';
import path from 'node:path';
import request from 'supertest';
import { computeFormHash, computeReasonHash, serverMessageSchema } from '@taskledger/shared';
import { testApp as app } from './helpers.js';
import { pool, ping, query } from '../src/db/pool.js';
import { provider } from '../src/chain/provider.js';
import { createSession } from '../src/auth/session.js';
import { applyChainEvent } from '../src/tasks/applyChainEvent.js';
import { integrations } from '../src/integrations/index.js';
import { config } from '../src/config.js';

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
    // File upload thật (GĐ8) nằm trên đĩa: xóa file trước, rồi mới xóa dòng trong database.
    const uploadedRows = await query(
      'SELECT storage_key FROM attachments WHERE owner_id IN (SELECT id FROM users WHERE username LIKE ?)',
      ['m05x\\_%'],
    );
    for (const uploadedRow of uploadedRows) {
      await unlink(path.join(config.uploadDir, uploadedRow.storage_key)).catch(() => {}); // file giả không có trên đĩa
    }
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
async function createTestUser({
  role = 'STAFF',
  clearance = 1,
  status = 'ACTIVE',
  hasWallet = true,
  hasPublicKey = true,
} = {}) {
  const user = {
    id: randomUUID(),
    username: `m05x_${RUN_ID}${userCounter++}`,
    role,
    wallet: hasWallet ? randomWallet() : null,
    publicKey: hasPublicKey ? fakeEphemeralPublicKey() : null,
  };
  await query(
    "INSERT INTO users (id, username, display_name, password_hash, must_change_password, totp_enabled, role, clearance, status, wallet_address, public_key) VALUES (?, ?, 'Người thử nhiệm vụ', 'chua-dung-toi', FALSE, TRUE, ?, ?, ?, ?, ?)",
    [
      user.id,
      user.username,
      role,
      clearance,
      status,
      user.wallet,
      user.publicKey && JSON.stringify(user.publicKey),
    ],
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
  assert.deepEqual(response.body.memberIds, [staffUser.id]);
  assert.deepEqual(response.body.keyWrap, taskBody.leaderKeyWrap); // khóa của chính Lãnh đạo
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

// ---------- GĐ3: phân quyền, chống IDOR, danh sách ----------

/**
 * Giả lập blockchain đã xác nhận giao dịch: đổi trạng thái thẳng trong database.
 * GĐ6 mới có applyChainEvent làm việc này đúng cách; test GĐ3 chỉ cần nhiệm vụ ở trạng thái mong muốn.
 */
let fakeChainTaskId = Math.floor(Math.random() * 1_000_000_000); // tránh trùng giữa các lần chạy

async function setTaskStatus(taskId, status) {
  const closedAt = ['COMPLETED', 'CANCELLED'].includes(status) ? new Date() : null;
  // Đã qua PENDING_CHAIN tức là contract đã cấp số nhiệm vụ: gán một số giả nếu chưa có.
  await query(
    'UPDATE tasks SET status = ?, closed_at = ?, chain_task_id = COALESCE(chain_task_id, ?) WHERE id = ?',
    [status, closedAt, fakeChainTaskId++, taskId],
  );
}

/** Lãnh đạo tạo một nhiệm vụ cấp mật 2, đã được chain xác nhận (ASSIGNED). */
async function createAssignedTask() {
  const leaderUser = await createLeader();
  const staffUsers = [await createTestUser({ clearance: 2 }), await createTestUser({ clearance: 3 })];
  const taskBody = buildTaskBody({ staffUsers, classification: 2 });
  assert.equal((await postTask(leaderUser, taskBody)).status, 201);
  await setTaskStatus(taskBody.id, 'ASSIGNED');
  return { leaderUser, staffUsers, taskBody };
}

const listTasks = (user, queryString = '') =>
  request(app).get(`/api/v1/tasks${queryString}`).set('Cookie', user.cookie);

test('Thành viên xem chi tiết: chỉ nhận keyWrap của chính mình, có ghi TASK_OPENED', { skip }, async () => {
  const { leaderUser, staffUsers, taskBody } = await createAssignedTask();
  const [firstStaff] = staffUsers;

  const response = await getTask(firstStaff, taskBody.id);

  assert.equal(response.status, 200);
  assert.deepEqual(response.body.keyWrap, taskBody.members[0].keyWrap);
  // Khóa công khai của Lãnh đạo để Người nộp mã hóa bài nộp (M07, R-ACL-05)
  assert.deepEqual(response.body.leaderPublicKey, leaderUser.publicKey);
  assert.equal(response.body.members, undefined); // không còn danh sách keyWrap của cả nhóm
  const logRows = await query("SELECT target FROM access_logs WHERE user_id = ? AND event = 'TASK_OPENED'", [
    firstStaff.id,
  ]);
  assert.deepEqual(
    logRows.map(logRow => logRow.target),
    [taskBody.id],
  );
});

test(
  'Nghiệm thu 1 (IDOR): người không có quyền nhận 404 giống hệt nhiệm vụ không tồn tại',
  { skip },
  async () => {
    const { taskBody } = await createAssignedTask();
    const outsiders = {
      'Nhân viên không được giao': await createTestUser({ clearance: 3 }),
      'Lãnh đạo khác': await createLeader(),
      'Quản trị viên': await createTestUser({ role: 'ADMIN', clearance: null }),
    };
    const notFoundResponse = await getTask(outsiders['Lãnh đạo khác'], randomUUID());

    for (const [caseName, outsider] of Object.entries(outsiders)) {
      const response = await getTask(outsider, taskBody.id);
      assert.equal(response.status, 404, caseName);
      assert.deepEqual(response.body, notFoundResponse.body, caseName); // không phân biệt được
    }
  },
);

test('Nghiệm thu 2: thành viên bị hạ cấp mật thì không còn thấy nhiệm vụ', { skip }, async () => {
  const { staffUsers, taskBody } = await createAssignedTask();
  const [firstStaff] = staffUsers;
  await query('UPDATE users SET clearance = 1 WHERE id = ?', [firstStaff.id]);

  assert.equal((await getTask(firstStaff, taskBody.id)).status, 404);
  assert.equal((await listTasks(firstStaff)).body.total, 0);
});

test('id sai định dạng (thử SQL injection): 404', { skip }, async () => {
  const leaderUser = await createLeader();

  const response = await getTask(leaderUser, encodeURIComponent("' OR '1'='1"));

  assert.equal(response.status, 404);
});

test('Danh sách: mỗi người chỉ thấy nhiệm vụ của mình, kèm keyWrap của mình', { skip }, async () => {
  const { leaderUser, staffUsers, taskBody } = await createAssignedTask();
  const outsiderStaff = await createTestUser({ clearance: 3 });

  const leaderList = await listTasks(leaderUser);
  const staffList = await listTasks(staffUsers[1]);
  const outsiderList = await listTasks(outsiderStaff);

  assert.deepEqual(
    leaderList.body.items.map(item => item.id),
    [taskBody.id],
  );
  assert.deepEqual(leaderList.body.items[0].keyWrap, taskBody.leaderKeyWrap);
  assert.deepEqual(
    staffList.body.items.map(item => item.id),
    [taskBody.id],
  );
  assert.deepEqual(staffList.body.items[0].keyWrap, taskBody.members[1].keyWrap);
  assert.equal(outsiderList.body.total, 0);
});

test('Danh sách: Nhân viên không thấy nhiệm vụ đang chờ chain, Lãnh đạo thì thấy', { skip }, async () => {
  const leaderUser = await createLeader();
  const staffUser = await createTestUser();
  await postTask(leaderUser, buildTaskBody({ staffUsers: [staffUser] })); // vẫn PENDING_CHAIN

  assert.equal((await listTasks(leaderUser)).body.total, 1);
  assert.equal((await listTasks(staffUser)).body.total, 0);
});

test('Danh sách: lọc theo trạng thái và phân trang 20 nhiệm vụ', { skip }, async () => {
  const leaderUser = await createLeader();
  const staffUser = await createTestUser();
  const createdIds = [];
  for (let taskNumber = 0; taskNumber < 21; taskNumber++) {
    const taskBody = buildTaskBody({ staffUsers: [staffUser] });
    await postTask(leaderUser, taskBody);
    createdIds.push(taskBody.id);
  }
  await setTaskStatus(createdIds[0], 'ASSIGNED');

  const firstPage = await listTasks(leaderUser);
  const secondPage = await listTasks(leaderUser, '?page=2');
  const assignedOnly = await listTasks(leaderUser, '?status=ASSIGNED');

  assert.equal(firstPage.body.total, 21);
  assert.equal(firstPage.body.items.length, 20);
  assert.equal(secondPage.body.items.length, 1);
  assert.deepEqual(
    assignedOnly.body.items.map(item => item.id),
    [createdIds[0]],
  );
  assert.equal((await listTasks(leaderUser, '?status=KHONG_CO')).status, 400);
});

test('Quản trị viên gọi danh sách nhiệm vụ: 403', { skip }, async () => {
  const adminUser = await createTestUser({ role: 'ADMIN', clearance: null });

  assert.equal((await listTasks(adminUser)).status, 403);
});

test(
  'BR-07: nhiệm vụ đã kết thúc, Nhân viên chỉ thấy tiêu đề, trạng thái, ngày kết thúc',
  { skip },
  async () => {
    const { leaderUser, staffUsers, taskBody } = await createAssignedTask();
    await setTaskStatus(taskBody.id, 'COMPLETED');

    const staffDetail = await getTask(staffUsers[0], taskBody.id);
    const staffList = await listTasks(staffUsers[0]);
    const leaderDetail = await getTask(leaderUser, taskBody.id);

    assert.deepEqual(Object.keys(staffDetail.body).sort(), [
      'closedAt',
      'encTitle',
      'id',
      'keyWrap',
      'status',
    ]);
    assert.deepEqual(Object.keys(staffList.body.items[0]).sort(), [
      'closedAt',
      'encTitle',
      'id',
      'keyWrap',
      'status',
    ]);
    assert.ok(leaderDetail.body.encDescription); // Lãnh đạo vẫn có đủ trong kho của mình
  },
);

// ---------- GĐ4: danh sách nhân viên để giao việc, chặn hạ cấp mật ----------

const listStaff = (user, queryString) =>
  request(app).get(`/api/v1/users/staff${queryString}`).set('Cookie', user.cookie);

test('GET /users/staff: chỉ Nhân viên đang hoạt động, có ví, có khóa, đủ cấp mật', { skip }, async () => {
  const leaderUser = await createLeader();
  const eligibleStaff = await createTestUser({ clearance: 2 });
  const notEligible = {
    'thiếu cấp mật': await createTestUser({ clearance: 1 }),
    'chưa có ví': await createTestUser({ clearance: 3, hasWallet: false }),
    'chưa có khóa': await createTestUser({ clearance: 3, hasPublicKey: false }),
    'bị vô hiệu hóa': await createTestUser({ clearance: 3, status: 'DISABLED' }),
    'là Lãnh đạo': await createLeader(),
  };

  const response = await listStaff(leaderUser, '?minClearance=2');

  assert.equal(response.status, 200);
  const returnedIds = response.body.items.map(item => item.id);
  assert.ok(returnedIds.includes(eligibleStaff.id));
  for (const [caseName, user] of Object.entries(notEligible)) {
    assert.ok(!returnedIds.includes(user.id), caseName);
  }
  const eligibleItem = response.body.items.find(item => item.id === eligibleStaff.id);
  assert.deepEqual(Object.keys(eligibleItem).sort(), [
    'clearance',
    'displayName',
    'id',
    'publicKey',
    'wallet',
  ]);
  assert.deepEqual(eligibleItem.publicKey, eligibleStaff.publicKey);
});

test('GET /users/staff: Nhân viên gọi 403, thiếu hoặc sai minClearance 400', { skip }, async () => {
  const leaderUser = await createLeader();
  const staffUser = await createTestUser();

  assert.equal((await listStaff(staffUser, '?minClearance=1')).status, 403);
  assert.equal((await listStaff(leaderUser, '')).status, 400);
  assert.equal((await listStaff(leaderUser, '?minClearance=4')).status, 400);
});

test('findOpenTasksAbove: tính cả thành viên lẫn Lãnh đạo, bỏ nhiệm vụ đã kết thúc', { skip }, async () => {
  const { leaderUser, staffUsers, taskBody } = await createAssignedTask(); // nhiệm vụ cấp 2
  const { findOpenTasksAbove } = await import('../src/db/tasks.js');

  const forMemberAtLevel1 = await findOpenTasksAbove(staffUsers[0].id, 1);
  const forMemberAtLevel2 = await findOpenTasksAbove(staffUsers[0].id, 2);
  const forLeaderAtLevel1 = await findOpenTasksAbove(leaderUser.id, 1);
  await setTaskStatus(taskBody.id, 'COMPLETED');
  const afterCompleted = await findOpenTasksAbove(staffUsers[0].id, 1);

  assert.deepEqual(forMemberAtLevel1, [{ id: taskBody.id, classification: 2, status: 'ASSIGNED' }]);
  assert.deepEqual(forMemberAtLevel2, []); // hạ xuống cấp 2 vẫn đủ cho nhiệm vụ cấp 2
  assert.deepEqual(
    forLeaderAtLevel1.map(task => task.id),
    [taskBody.id],
  );
  assert.deepEqual(afterCompleted, []);
});

test(
  'Nối với M02: Quản trị viên hạ cấp mật thành viên đang làm việc cấp cao thì 409',
  { skip },
  async testContext => {
    const { staffUsers, taskBody } = await createAssignedTask();
    const adminUser = await createTestUser({ role: 'ADMIN', clearance: null });
    // Từ M04, đổi cấp mật sẽ gọi syncMember thật (ghi lên chain). Test này chỉ kiểm quy tắc 409 của
    // M05 nên thay bằng hàm giả; ghi lên chain thật có test riêng trong chainRegistrar.test.js.
    const realSyncMember = integrations.syncMember;
    integrations.syncMember = async () => ({ synced: false });
    testContext.after(() => {
      integrations.syncMember = realSyncMember;
    });
    const demote = () =>
      request(app)
        .patch(`/api/v1/admin/users/${staffUsers[0].id}`)
        .set('Cookie', adminUser.cookie)
        .send({ clearance: 1 });

    const blockedResponse = await demote();
    assert.equal(blockedResponse.status, 409);
    assert.deepEqual(
      blockedResponse.body.error.tasks.map(task => task.id),
      [taskBody.id],
    );

    await setTaskStatus(taskBody.id, 'COMPLETED'); // nhiệm vụ kết thúc thì hạ được
    assert.equal((await demote()).status, 200);
  },
);

// ---------- GĐ5: phản hồi, nộp bài, làm lại, dấu vân tay chat ----------

/** Bài nộp mã hóa ECIES bằng khóa công khai của Lãnh đạo: có thêm ephPub. */
const fakeEciesCiphertext = (plainBytes = 300) => ({
  ...fakeCiphertext(plainBytes),
  ephPub: fakeEphemeralPublicKey(),
});

const postAction = (user, taskId, action, body) =>
  request(app).post(`/api/v1/tasks/${taskId}/${action}`).set('Cookie', user.cookie).send(body);
const getChatDigest = (user, taskId) =>
  request(app).get(`/api/v1/tasks/${taskId}/chat-digest`).set('Cookie', user.cookie);

async function findTaskStatus(taskId) {
  const [taskRow] = await query('SELECT status FROM tasks WHERE id = ?', [taskId]);
  return taskRow.status;
}

/** Tạo file đính kèm loại SUBMISSION của một người (GĐ8 mới có API upload thật). */
async function createSubmissionAttachment(ownerUser) {
  const attachmentId = randomUUID();
  await query(
    "INSERT INTO attachments (id, owner_id, purpose, storage_key, enc_meta, size_bytes, sha256) VALUES (?, ?, 'SUBMISSION', ?, ?, 100, ?)",
    [
      attachmentId,
      ownerUser.id,
      randomBytes(32).toString('hex'),
      JSON.stringify(fakeCiphertext()),
      '0x' + randomBytes(32).toString('hex'),
    ],
  );
  return attachmentId;
}

test('T3: thành viên báo không làm được, lưu bản mã, trạng thái KHÔNG đổi', { skip }, async () => {
  const { staffUsers, taskBody } = await createAssignedTask();
  const encReason = fakeCiphertext(100);

  const response = await postAction(staffUsers[1], taskBody.id, 'feedback', { encReason });

  assert.equal(response.status, 201);
  assert.equal(response.body.reasonHash, await computeReasonHash(encReason));
  assert.equal(response.body.contractCall.method, 'reportCannotDo');
  assert.equal(response.body.contractCall.args[1], response.body.reasonHash);
  assert.equal(await findTaskStatus(taskBody.id), 'ASSIGNED'); // chờ blockchain (GĐ6)
});

test('T4: Người nộp nộp 2 lần ra v1, v2; bản cũ còn nguyên; trạng thái chưa đổi', { skip }, async () => {
  const { staffUsers, taskBody } = await createAssignedTask();
  await setTaskStatus(taskBody.id, 'IN_PROGRESS');
  const submitter = staffUsers[0];
  const firstContent = fakeEciesCiphertext();

  const firstResponse = await postAction(submitter, taskBody.id, 'submissions', { encContent: firstContent });
  const secondResponse = await postAction(submitter, taskBody.id, 'submissions', {
    encContent: fakeEciesCiphertext(),
  });

  assert.equal(firstResponse.status, 201);
  assert.equal(firstResponse.body.version, 1);
  assert.equal(secondResponse.body.version, 2);
  assert.notEqual(firstResponse.body.submissionHash, secondResponse.body.submissionHash);
  assert.equal(firstResponse.body.contractCall.method, 'submit');
  const savedRows = await query(
    'SELECT version, enc_content FROM submissions WHERE task_id = ? ORDER BY version',
    [taskBody.id],
  );
  assert.deepEqual(
    savedRows.map(savedRow => savedRow.version),
    [1, 2],
  );
  assert.deepEqual(savedRows[0].enc_content, firstContent); // v1 không bị ghi đè (BR-05)
  assert.equal(await findTaskStatus(taskBody.id), 'IN_PROGRESS');
});

test('T4: thành viên khác nộp 403; nộp khi chưa nhận việc 409; người ngoài 404', { skip }, async () => {
  const { staffUsers, taskBody } = await createAssignedTask(); // đang ASSIGNED
  const outsider = await createTestUser({ clearance: 3 });
  const body = { encContent: fakeEciesCiphertext() };

  assert.equal((await postAction(staffUsers[0], taskBody.id, 'submissions', body)).status, 409);
  await setTaskStatus(taskBody.id, 'IN_PROGRESS');
  assert.equal((await postAction(staffUsers[1], taskBody.id, 'submissions', body)).status, 403);
  assert.equal((await postAction(outsider, taskBody.id, 'submissions', body)).status, 404);
});

test('T4: file đính kèm của người khác làm hỏng bài nộp thì không lưu gì', { skip }, async () => {
  const { staffUsers, taskBody } = await createAssignedTask();
  await setTaskStatus(taskBody.id, 'IN_PROGRESS');
  const ownAttachmentId = await createSubmissionAttachment(staffUsers[0]);
  const othersAttachmentId = await createSubmissionAttachment(staffUsers[1]);

  const response = await postAction(staffUsers[0], taskBody.id, 'submissions', {
    encContent: fakeEciesCiphertext(),
    attachmentIds: [ownAttachmentId, othersAttachmentId],
  });

  assert.equal(response.body.error.code, 'INVALID_ATTACHMENT');
  assert.equal((await query('SELECT id FROM submissions WHERE task_id = ?', [taskBody.id])).length, 0);
  const [ownAttachment] = await query('SELECT submission_id FROM attachments WHERE id = ?', [
    ownAttachmentId,
  ]);
  assert.equal(ownAttachment.submission_id, null); // rollback trả file về như cũ
});

test('T5: Lãnh đạo yêu cầu làm lại khi đã nộp; Nhân viên thì 403', { skip }, async () => {
  const { leaderUser, staffUsers, taskBody } = await createAssignedTask();
  await setTaskStatus(taskBody.id, 'SUBMITTED');
  const body = { encReason: fakeCiphertext(50) };

  const leaderResponse = await postAction(leaderUser, taskBody.id, 'rework', body);
  const staffResponse = await postAction(staffUsers[0], taskBody.id, 'rework', body);

  assert.equal(leaderResponse.status, 200);
  assert.equal(leaderResponse.body.contractCall.method, 'requestRework');
  assert.equal(staffResponse.status, 403);
  assert.equal(await findTaskStatus(taskBody.id), 'SUBMITTED');
});

test('chat-digest: chưa nộp thì chỉ Hủy được; đã nộp thì Hoàn thành hoặc Hủy', { skip }, async () => {
  const { leaderUser, staffUsers, taskBody } = await createAssignedTask();
  await setTaskStatus(taskBody.id, 'IN_PROGRESS');

  const inProgressResponse = await getChatDigest(leaderUser, taskBody.id);
  await setTaskStatus(taskBody.id, 'SUBMITTED');
  const submittedResponse = await getChatDigest(leaderUser, taskBody.id);

  assert.equal(inProgressResponse.status, 200);
  assert.equal(inProgressResponse.body.contractCalls.complete, null);
  assert.equal(inProgressResponse.body.contractCalls.cancel.method, 'cancel');
  assert.equal(submittedResponse.body.contractCalls.complete.method, 'complete');
  assert.equal((await getChatDigest(staffUsers[0], taskBody.id)).status, 403);
});

test('Nhiệm vụ đã kết thúc: mọi hành động đều bị từ chối (BR-08)', { skip }, async () => {
  const { leaderUser, staffUsers, taskBody } = await createAssignedTask();
  await setTaskStatus(taskBody.id, 'COMPLETED');

  assert.equal(
    (await postAction(staffUsers[0], taskBody.id, 'feedback', { encReason: fakeCiphertext() })).status,
    409,
  );
  assert.equal((await getChatDigest(leaderUser, taskBody.id)).status, 409);
});

// ---------- GĐ6: máy trạng thái applyChainEvent ----------

/**
 * Sự kiện TaskEvent giả, đúng dạng M04 truyền vào sau khi đã xác minh giao dịch trên chain.
 * Mỗi sự kiện một txHash ngẫu nhiên, như mỗi giao dịch thật có một mã riêng.
 */
function buildChainEvent({ action, chainTaskId, dataHash = '0x' + '0'.repeat(64), actor = randomWallet() }) {
  return {
    txHash: '0x' + randomBytes(32).toString('hex'),
    taskId: chainTaskId,
    action,
    actor,
    dataHash,
    block: 1,
    at: new Date(),
  };
}

async function findTaskRow(taskId) {
  const [taskRow] = await query('SELECT * FROM tasks WHERE id = ?', [taskId]);
  return taskRow;
}

/** Nhiệm vụ vừa tạo (PENDING_CHAIN) kèm formHash server đã tính. */
async function createPendingTask() {
  const leaderUser = await createLeader();
  const staffUsers = [await createTestUser({ clearance: 2 }), await createTestUser({ clearance: 2 })];
  const taskBody = buildTaskBody({ staffUsers, classification: 2 });
  const response = await postTask(leaderUser, taskBody);
  return { leaderUser, staffUsers, taskBody, formHash: response.body.formHash };
}

test('Vòng đời đầy đủ: Giao, Nhận, Nộp, Làm lại, Nộp lại, Hoàn thành', { skip }, async () => {
  const { leaderUser, staffUsers, taskBody, formHash } = await createPendingTask();
  const submitter = staffUsers[0];
  const task = { id: taskBody.id };
  const chainTaskId = fakeChainTaskId++;

  await applyChainEvent(task, buildChainEvent({ action: 'Create', chainTaskId, dataHash: formHash }));
  assert.equal((await findTaskRow(task.id)).status, 'ASSIGNED');

  await applyChainEvent(task, buildChainEvent({ action: 'Accept', chainTaskId }));
  assert.equal((await findTaskRow(task.id)).status, 'IN_PROGRESS');

  const firstSubmission = await postAction(submitter, task.id, 'submissions', {
    encContent: fakeEciesCiphertext(),
  });
  const submitEvent = buildChainEvent({
    action: 'Submit',
    chainTaskId,
    dataHash: firstSubmission.body.submissionHash,
  });
  await applyChainEvent(task, submitEvent);
  assert.equal((await findTaskRow(task.id)).status, 'SUBMITTED');
  const [confirmedSubmission] = await query('SELECT tx_hash FROM submissions WHERE id = ?', [
    firstSubmission.body.submissionId,
  ]);
  assert.equal(confirmedSubmission.tx_hash, submitEvent.txHash); // bài nộp đã gắn với giao dịch

  await applyChainEvent(task, buildChainEvent({ action: 'Rework', chainTaskId }));
  const afterRework = await findTaskRow(task.id);
  assert.equal(afterRework.status, 'IN_PROGRESS');
  assert.equal(afterRework.rework_count, 1);

  const secondSubmission = await postAction(submitter, task.id, 'submissions', {
    encContent: fakeEciesCiphertext(),
  });
  assert.equal(secondSubmission.body.version, 2);
  await applyChainEvent(
    task,
    buildChainEvent({ action: 'Submit', chainTaskId, dataHash: secondSubmission.body.submissionHash }),
  );

  const digestResponse = await getChatDigest(leaderUser, task.id);
  await applyChainEvent(
    task,
    buildChainEvent({ action: 'Complete', chainTaskId, dataHash: digestResponse.body.chatDigest }),
  );
  const closedTask = await findTaskRow(task.id);
  assert.equal(closedTask.status, 'COMPLETED');
  assert.ok(closedTask.closed_at);
  assert.equal(closedTask.chat_digest, digestResponse.body.chatDigest);
  const chainEventRows = await query(
    'SELECT action FROM chain_events WHERE task_id = ? ORDER BY applied_at',
    [task.id],
  );
  assert.equal(chainEventRows.length, 6); // 6 giao dịch, mỗi giao dịch một biên nhận
});

test('Nghiệm thu 4: chuyển sai bảng bị từ chối, không đổi gì, không ghi biên nhận', { skip }, async () => {
  const { taskBody } = await createAssignedTask();
  const { chain_task_id: chainTaskId } = await findTaskRow(taskBody.id);

  await assert.rejects(
    applyChainEvent({ id: taskBody.id }, buildChainEvent({ action: 'Complete', chainTaskId })),
    error => error.status === 422 && error.code === 'INVALID_TRANSITION',
  );
  assert.equal((await findTaskRow(taskBody.id)).status, 'ASSIGNED');
  assert.equal((await query('SELECT tx_hash FROM chain_events WHERE task_id = ?', [taskBody.id])).length, 0);
});

test('Cùng một giao dịch tới hai lần (confirm-tx và listener): chỉ áp dụng một lần', { skip }, async () => {
  const { taskBody } = await createAssignedTask();
  await setTaskStatus(taskBody.id, 'SUBMITTED');
  const { chain_task_id: chainTaskId } = await findTaskRow(taskBody.id);
  const reworkEvent = buildChainEvent({ action: 'Rework', chainTaskId });

  // Gửi hai lần CÙNG LÚC: FOR UPDATE buộc lần sau chờ lần trước xong, rồi thấy biên nhận và bỏ qua.
  const results = await Promise.all([
    applyChainEvent({ id: taskBody.id }, reworkEvent),
    applyChainEvent({ id: taskBody.id }, reworkEvent),
  ]);

  assert.deepEqual(results.map(result => result.applied).sort(), [false, true]);
  assert.equal((await findTaskRow(taskBody.id)).rework_count, 1); // không bị cộng 2 lần
});

test('T1: hash trên chain khác formHash server đã tính thì không nhận', { skip }, async () => {
  const { taskBody } = await createPendingTask();
  const wrongHash = '0x' + 'f'.repeat(64);

  await assert.rejects(
    applyChainEvent(
      { id: taskBody.id },
      buildChainEvent({ action: 'Create', chainTaskId: fakeChainTaskId++, dataHash: wrongHash }),
    ),
    error => error.code === 'HASH_MISMATCH',
  );
  assert.equal((await findTaskRow(taskBody.id)).status, 'PENDING_CHAIN');
});

test('Sự kiện của nhiệm vụ khác trên chain thì không nhận', { skip }, async () => {
  const { taskBody } = await createAssignedTask();

  await assert.rejects(
    applyChainEvent({ id: taskBody.id }, buildChainEvent({ action: 'Accept', chainTaskId: -1 })),
    error => error.code === 'TASK_MISMATCH',
  );
});

test('T3: phản hồi chỉ hiện sau khi blockchain xác nhận, kèm cờ hasFeedback', { skip }, async () => {
  const { leaderUser, staffUsers, taskBody } = await createAssignedTask();
  const { chain_task_id: chainTaskId } = await findTaskRow(taskBody.id);
  const feedbackResponse = await postAction(staffUsers[1], taskBody.id, 'feedback', {
    encReason: fakeCiphertext(),
  });

  const beforeConfirm = await getTask(leaderUser, taskBody.id);
  await applyChainEvent(
    { id: taskBody.id },
    buildChainEvent({ action: 'Feedback', chainTaskId, dataHash: feedbackResponse.body.reasonHash }),
  );
  const afterConfirm = await getTask(leaderUser, taskBody.id);

  assert.equal(beforeConfirm.body.feedbacks.length, 0);
  assert.equal(beforeConfirm.body.hasFeedback, false);
  assert.equal(afterConfirm.body.feedbacks.length, 1);
  assert.equal(afterConfirm.body.hasFeedback, true);
  assert.equal(afterConfirm.body.status, 'ASSIGNED'); // trạng thái không đổi (BR-04)
});

test('Hoàn thành: dấu vân tay chat không khớp thì không đóng, không xóa chat', { skip }, async () => {
  const { taskBody } = await createAssignedTask();
  await setTaskStatus(taskBody.id, 'SUBMITTED');
  const { chain_task_id: chainTaskId } = await findTaskRow(taskBody.id);
  const purgedTaskIds = [];
  const realPurgeChat = integrations.purgeChat;
  integrations.purgeChat = async (_connection, taskId) => void purgedTaskIds.push(taskId);

  try {
    await assert.rejects(
      applyChainEvent(
        { id: taskBody.id },
        buildChainEvent({ action: 'Complete', chainTaskId, dataHash: '0x' + '1'.repeat(64) }),
      ),
      error => error.code === 'CHAT_DIGEST_MISMATCH',
    );
  } finally {
    integrations.purgeChat = realPurgeChat;
  }
  assert.deepEqual(purgedTaskIds, []);
  assert.equal((await findTaskRow(taskBody.id)).status, 'SUBMITTED');
});

test('Thông báo realtime: nộp bài thì báo Lãnh đạo, chỉ gửi mã, không gửi nội dung', { skip }, async () => {
  const { leaderUser, staffUsers, taskBody } = await createAssignedTask();
  await setTaskStatus(taskBody.id, 'IN_PROGRESS');
  const { chain_task_id: chainTaskId } = await findTaskRow(taskBody.id);
  const submission = await postAction(staffUsers[0], taskBody.id, 'submissions', {
    encContent: fakeEciesCiphertext(),
  });
  const notifications = [];
  const roomBroadcasts = [];
  const realNotifyUser = integrations.notifyUser;
  const realBroadcastToTask = integrations.broadcastToTask;
  integrations.notifyUser = async (userId, notification) => void notifications.push({ userId, notification });
  integrations.broadcastToTask = async (_taskId, message) => void roomBroadcasts.push(message);

  try {
    await applyChainEvent(
      { id: taskBody.id },
      buildChainEvent({ action: 'Submit', chainTaskId, dataHash: submission.body.submissionHash }),
    );
  } finally {
    integrations.notifyUser = realNotifyUser;
    integrations.broadcastToTask = realBroadcastToTask;
  }
  assert.deepEqual(notifications, [
    { userId: leaderUser.id, notification: { type: 'notify', kind: 'SUBMITTED', taskId: taskBody.id } },
  ]);
  assert.deepEqual(roomBroadcasts, [
    { type: 'task.updated', taskId: taskBody.id, status: 'SUBMITTED', hasFeedback: false },
  ]);
  // Đúng định dạng mục 9.3 mà giao diện (M07) dùng để đọc: schema dùng chung ở shared/wsSchemas.js
  for (const sentMessage of [...notifications.map(({ notification }) => notification), ...roomBroadcasts]) {
    assert.ok(serverMessageSchema.safeParse(sentMessage).success, JSON.stringify(sentMessage));
  }
});

// ---------- GĐ7: Lãnh đạo xem bài nộp, kho lưu trữ ----------

const getSubmissions = (user, taskId) =>
  request(app).get(`/api/v1/tasks/${taskId}/submissions`).set('Cookie', user.cookie);
const getArchive = (user, queryString = '') =>
  request(app).get(`/api/v1/archive${queryString}`).set('Cookie', user.cookie);

/** Nhiệm vụ đang làm, Người nộp đã nộp và chain đã xác nhận một phiên bản. */
async function createTaskWithConfirmedSubmission() {
  const assigned = await createAssignedTask();
  await setTaskStatus(assigned.taskBody.id, 'IN_PROGRESS');
  const { chain_task_id: chainTaskId } = await findTaskRow(assigned.taskBody.id);
  const attachmentId = await createSubmissionAttachment(assigned.staffUsers[0]);
  const submission = await postAction(assigned.staffUsers[0], assigned.taskBody.id, 'submissions', {
    encContent: fakeEciesCiphertext(),
    attachmentIds: [attachmentId],
  });
  await applyChainEvent(
    { id: assigned.taskBody.id },
    buildChainEvent({ action: 'Submit', chainTaskId, dataHash: submission.body.submissionHash }),
  );
  return { ...assigned, submission: submission.body, attachmentId, chainTaskId };
}

test('Lãnh đạo xem bài nộp đã lên chain, kèm file, có ghi SUBMISSION_OPENED', { skip }, async () => {
  const { leaderUser, taskBody, submission, attachmentId } = await createTaskWithConfirmedSubmission();

  const response = await getSubmissions(leaderUser, taskBody.id);

  assert.equal(response.status, 200);
  assert.equal(response.body.items.length, 1);
  assert.equal(response.body.items[0].version, 1);
  assert.equal(response.body.items[0].submissionHash, submission.submissionHash);
  assert.deepEqual(
    response.body.items[0].attachments.map(attachment => attachment.id),
    [attachmentId],
  );
  const logRows = await query(
    "SELECT target FROM access_logs WHERE user_id = ? AND event = 'SUBMISSION_OPENED'",
    [leaderUser.id],
  );
  assert.deepEqual(
    logRows.map(logRow => logRow.target),
    [taskBody.id],
  );
});

test('Bài nộp chưa ký giao dịch thì Lãnh đạo chưa thấy', { skip }, async () => {
  const { leaderUser, staffUsers, taskBody } = await createTaskWithConfirmedSubmission();
  await setTaskStatus(taskBody.id, 'IN_PROGRESS'); // giả sử Lãnh đạo đã cho làm lại
  await postAction(staffUsers[0], taskBody.id, 'submissions', { encContent: fakeEciesCiphertext() }); // v2, chưa ký

  const response = await getSubmissions(leaderUser, taskBody.id);

  assert.deepEqual(
    response.body.items.map(item => item.version),
    [1],
  );
});

test('Người nộp, thành viên khác, Lãnh đạo khác xem bài nộp: 404', { skip }, async () => {
  const { staffUsers, taskBody } = await createTaskWithConfirmedSubmission();
  const otherLeader = await createLeader();

  for (const viewer of [staffUsers[0], staffUsers[1], otherLeader]) {
    assert.equal((await getSubmissions(viewer, taskBody.id)).status, 404);
  }
});

test(
  'Kho lưu trữ: chỉ nhiệm vụ đã kết thúc của chính mình, lọc theo trạng thái và tháng',
  { skip },
  async () => {
    const leaderUser = await createLeader();
    const staffUser = await createTestUser();
    const taskIds = [];
    for (let taskNumber = 0; taskNumber < 3; taskNumber++) {
      const taskBody = buildTaskBody({ staffUsers: [staffUser] });
      await postTask(leaderUser, taskBody);
      taskIds.push(taskBody.id);
    }
    await setTaskStatus(taskIds[0], 'COMPLETED');
    await setTaskStatus(taskIds[1], 'CANCELLED');
    await setTaskStatus(taskIds[2], 'IN_PROGRESS'); // chưa kết thúc: không nằm trong kho
    await query("UPDATE tasks SET closed_at = '2026-01-15 10:00:00' WHERE id = ?", [taskIds[1]]);
    const currentMonth = new Date().toISOString().slice(0, 7);

    const allArchived = await getArchive(leaderUser);
    const completedOnly = await getArchive(leaderUser, '?status=COMPLETED');
    const january = await getArchive(leaderUser, '?month=2026-01');
    const thisMonth = await getArchive(leaderUser, `?month=${currentMonth}`);

    assert.deepEqual(allArchived.body.items.map(item => item.id).sort(), [taskIds[0], taskIds[1]].sort());
    assert.deepEqual(
      completedOnly.body.items.map(item => item.id),
      [taskIds[0]],
    );
    assert.deepEqual(
      january.body.items.map(item => item.id),
      [taskIds[1]],
    );
    assert.deepEqual(
      thisMonth.body.items.map(item => item.id),
      [taskIds[0]],
    );
    assert.equal((await getArchive(await createLeader())).body.total, 0); // Lãnh đạo khác: kho trống
  },
);

test('Kho lưu trữ: Nhân viên 403, tham số sai 400', { skip }, async () => {
  const leaderUser = await createLeader();
  const staffUser = await createTestUser();

  assert.equal((await getArchive(staffUser)).status, 403);
  assert.equal((await getArchive(leaderUser, '?month=2026-13')).status, 400);
  assert.equal((await getArchive(leaderUser, '?status=IN_PROGRESS')).status, 400);
});

// ---------- GĐ8: upload và tải file đính kèm ----------

/** Upload một "bản mã" giả: byte ngẫu nhiên, đúng như file đã mã hóa trông với server. */
function uploadFile(user, { purpose, sizeBytes = 1000, fileBytes = randomBytes(sizeBytes) }) {
  return request(app)
    .post('/api/v1/attachments')
    .set('Cookie', user.cookie)
    .field('purpose', purpose)
    .field('encMeta', JSON.stringify(fakeCiphertext(100)))
    .attach('file', fileBytes, 'ten-goc-bi-bo-qua.pdf');
}

const downloadFile = (user, attachmentId) =>
  request(app)
    .get(`/api/v1/attachments/${attachmentId}`)
    .set('Cookie', user.cookie)
    .buffer(true)
    .parse((response, callback) => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => callback(null, Buffer.concat(chunks)));
    });

test('Upload: server tự tính sha256, lưu tên ngẫu nhiên ngoài thư mục web', { skip }, async () => {
  const leaderUser = await createLeader();
  const fileBytes = randomBytes(2000);

  const response = await uploadFile(leaderUser, { purpose: 'TASK_FORM', fileBytes });

  assert.equal(response.status, 201);
  assert.equal(response.body.sizeBytes, 2000);
  const { createHash } = await import('node:crypto');
  assert.equal(response.body.sha256, '0x' + createHash('sha256').update(fileBytes).digest('hex'));
  const [savedRow] = await query('SELECT storage_key FROM attachments WHERE id = ?', [response.body.id]);
  assert.match(savedRow.storage_key, /^[0-9a-f]{64}$/); // không phải "ten-goc-bi-bo-qua.pdf"
});

test('Upload: sai vai trò 403, quá 10 MB + 16 byte 413, thiếu encMeta 400', { skip }, async () => {
  const leaderUser = await createLeader();
  const staffUser = await createTestUser();

  assert.equal((await uploadFile(staffUser, { purpose: 'TASK_FORM' })).status, 403);
  assert.equal((await uploadFile(leaderUser, { purpose: 'SUBMISSION' })).status, 403);
  const tooLarge = await uploadFile(leaderUser, { purpose: 'TASK_FORM', sizeBytes: 10 * 1024 * 1024 + 17 });
  assert.equal(tooLarge.status, 413);
  const missingMeta = await request(app)
    .post('/api/v1/attachments')
    .set('Cookie', leaderUser.cookie)
    .field('purpose', 'TASK_FORM')
    .attach('file', randomBytes(100), 'x.bin');
  assert.equal(missingMeta.status, 400);
});

test(
  'Tải file form giao: thành viên tải được đúng byte, kiểu octet-stream, dạng tải xuống',
  { skip },
  async () => {
    const leaderUser = await createLeader();
    const staffUsers = [await createTestUser({ clearance: 2 }), await createTestUser({ clearance: 2 })];
    const fileBytes = randomBytes(3000);
    const upload = await uploadFile(leaderUser, { purpose: 'TASK_FORM', fileBytes });
    const taskBody = { ...buildTaskBody({ staffUsers, classification: 2 }), attachmentIds: [upload.body.id] };
    await postTask(leaderUser, taskBody);
    await setTaskStatus(taskBody.id, 'ASSIGNED');

    const memberDownload = await downloadFile(staffUsers[0], upload.body.id);
    const detail = await getTask(staffUsers[0], taskBody.id);

    assert.equal(memberDownload.status, 200);
    assert.ok(Buffer.compare(memberDownload.body, fileBytes) === 0);
    assert.equal(memberDownload.headers['content-type'], 'application/octet-stream');
    assert.match(memberDownload.headers['content-disposition'], /^attachment;/);
    assert.deepEqual(
      detail.body.attachments.map(attachment => attachment.id),
      [upload.body.id],
    );
  },
);

test('Tải file: người ngoài, file chưa gắn của người khác, id lạ đều 404', { skip }, async () => {
  const leaderUser = await createLeader();
  const staffUser = await createTestUser();
  const outsider = await createTestUser({ clearance: 3 });
  const taskFile = await uploadFile(leaderUser, { purpose: 'TASK_FORM' });
  const taskBody = { ...buildTaskBody({ staffUsers: [staffUser] }), attachmentIds: [taskFile.body.id] };
  await postTask(leaderUser, taskBody);
  await setTaskStatus(taskBody.id, 'ASSIGNED');
  const unattachedFile = await uploadFile(leaderUser, { purpose: 'TASK_FORM' });

  assert.equal((await downloadFile(outsider, taskFile.body.id)).status, 404);
  assert.equal((await downloadFile(staffUser, unattachedFile.body.id)).status, 404);
  assert.equal((await downloadFile(leaderUser, unattachedFile.body.id)).status, 200); // chủ file thì được
  assert.equal((await downloadFile(leaderUser, randomUUID())).status, 404);
});

test('Tải file bài nộp: chỉ Lãnh đạo; Người nộp sau khi nộp cũng không tải lại được', { skip }, async () => {
  const { leaderUser, staffUsers, taskBody } = await createAssignedTask();
  await setTaskStatus(taskBody.id, 'IN_PROGRESS');
  const upload = await uploadFile(staffUsers[0], { purpose: 'SUBMISSION' });
  await postAction(staffUsers[0], taskBody.id, 'submissions', {
    encContent: fakeEciesCiphertext(),
    attachmentIds: [upload.body.id],
  });

  assert.equal((await downloadFile(leaderUser, upload.body.id)).status, 200);
  assert.equal((await downloadFile(staffUsers[0], upload.body.id)).status, 404);
  assert.equal((await downloadFile(staffUsers[1], upload.body.id)).status, 404);
});

// ---------- GĐ9: job báo quá hạn ----------

/** Đặt hạn chót về quá khứ (API không cho tạo nhiệm vụ đã quá hạn, nên sửa thẳng database). */
const moveDeadlineToPast = taskId =>
  query('UPDATE tasks SET deadline = UTC_TIMESTAMP(3) - INTERVAL 1 HOUR WHERE id = ?', [taskId]);

/** Chạy job với notifyUser được thay bằng hàm ghi lại, trả các thông báo thuộc nhiệm vụ đang xét. */
async function runOverdueCheckCollecting(taskId) {
  const { runOverdueCheck } = await import('../src/jobs/overdue.js');
  const notifications = [];
  const realNotifyUser = integrations.notifyUser;
  integrations.notifyUser = async (userId, notification) => void notifications.push({ userId, notification });
  try {
    await runOverdueCheck();
  } finally {
    integrations.notifyUser = realNotifyUser;
  }
  // Database có thể còn nhiệm vụ quá hạn khác (dữ liệu mẫu): chỉ xét thông báo của nhiệm vụ này.
  return notifications.filter(({ notification }) => notification.taskId === taskId);
}

test('Quá hạn: báo Lãnh đạo và mọi thành viên đúng một lần, trạng thái không đổi', { skip }, async () => {
  const { leaderUser, staffUsers, taskBody } = await createAssignedTask();
  await setTaskStatus(taskBody.id, 'IN_PROGRESS');
  await moveDeadlineToPast(taskBody.id);

  const firstRun = await runOverdueCheckCollecting(taskBody.id);
  const secondRun = await runOverdueCheckCollecting(taskBody.id);

  assert.deepEqual(
    firstRun.map(({ userId }) => userId).sort(),
    [leaderUser.id, ...staffUsers.map(staffUser => staffUser.id)].sort(),
  );
  assert.deepEqual(firstRun[0].notification, { type: 'notify', kind: 'OVERDUE', taskId: taskBody.id });
  assert.deepEqual(secondRun, []); // cờ overdue_notified chặn báo lặp
  assert.equal((await findTaskRow(taskBody.id)).status, 'IN_PROGRESS'); // BR-03: không tự đổi trạng thái
});

test('Quá hạn: không báo nhiệm vụ chưa quá hạn, chưa lên chain hoặc đã kết thúc', { skip }, async () => {
  const notYetDue = await createAssignedTask();
  const pending = await createPendingTask();
  const completed = await createAssignedTask();
  await moveDeadlineToPast(pending.taskBody.id);
  await moveDeadlineToPast(completed.taskBody.id);
  await setTaskStatus(completed.taskBody.id, 'COMPLETED');

  for (const { taskBody } of [notYetDue, pending, completed]) {
    assert.deepEqual(await runOverdueCheckCollecting(taskBody.id), [], taskBody.id);
  }
});

test('Quá hạn: hai lượt chạy cùng lúc vẫn chỉ báo một lần', { skip }, async () => {
  const { taskBody } = await createAssignedTask();
  await moveDeadlineToPast(taskBody.id);
  const { claimOverdueNotification } = await import('../src/db/tasks.js');

  const claims = await Promise.all([
    claimOverdueNotification(taskBody.id),
    claimOverdueNotification(taskBody.id),
  ]);

  assert.deepEqual(claims.sort(), [false, true]);
});

// ---------- GĐ10: nghiệm thu ----------

test(
  'Nghiệm thu 5: câu đã nhập không xuất hiện ở bất kỳ bảng MySQL nào, chỉ có bản mã',
  { skip },
  async () => {
    const { createCipheriv } = await import('node:crypto');
    // Mã hóa thật bằng AES-256-GCM như trình duyệt (M06) sẽ làm: khóa nằm ở "trình duyệt" (biến cục
    // bộ trong test), server không bao giờ nhận được khóa này.
    const secretSentence = `Kế hoạch tuyệt mật số ${RUN_ID}`;
    const browserKey = randomBytes(32);
    const encryptLikeBrowser = plainText => {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', browserKey, iv);
      const ct = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final(), cipher.getAuthTag()]);
      return { ct: ct.toString('base64'), iv: iv.toString('base64') };
    };
    const leaderUser = await createLeader();
    const staffUser = await createTestUser();
    const taskBody = {
      ...buildTaskBody({ staffUsers: [staffUser] }),
      encTitle: encryptLikeBrowser(secretSentence),
      encDescription: encryptLikeBrowser(`Mô tả: ${secretSentence}`),
    };
    assert.equal((await postTask(leaderUser, taskBody)).status, 201);

    // Quét MỌI cột kiểu chữ và JSON của MỌI bảng trong database. Tên bảng, tên cột lấy từ
    // information_schema (không phải dữ liệu người dùng) nên ghép vào câu SQL được; giá trị cần tìm
    // vẫn truyền bằng dấu ?. Đây là file test, không thuộc server/src nên không vi phạm M05-R13.
    const columnRows = await query(
      "SELECT TABLE_NAME AS table_name, COLUMN_NAME AS column_name FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND DATA_TYPE IN ('char', 'varchar', 'text', 'mediumtext', 'longtext', 'json')",
    );
    assert.ok(columnRows.length > 10, 'phải quét được các cột của database');
    const tablesContainingSecret = [];
    for (const { table_name: tableName, column_name: columnName } of columnRows) {
      const [{ total }] = await query(
        'SELECT COUNT(*) AS total FROM `' + tableName + '` WHERE CAST(`' + columnName + '` AS CHAR) LIKE ?',
        ['%' + secretSentence + '%'],
      );
      if (Number(total) > 0) tablesContainingSecret.push(`${tableName}.${columnName}`);
    }

    assert.deepEqual(tablesContainingSecret, []);
  },
);
