// Kiểm thử API nhiệm vụ (gói M05). Chạy trên MySQL thật; MySQL chưa chạy thì các test bị bỏ qua.
// Tài khoản thử có tiền tố "m05x_" và bị xóa hết sau khi chạy xong.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes, generateKeyPairSync, createPublicKey, verify } from 'node:crypto';
import { unlink } from 'node:fs/promises';
import path from 'node:path';
import request from 'supertest';
import {
  computeFormHash,
  computeReasonHash,
  computeSubmissionHash,
  computeTaskEventHash,
  GENESIS_PREV_HASH,
  serverMessageSchema,
  buildEventReceiptStatement,
  buildChainAnchorStatement,
  serverKeyIdFor,
  buildActionStatement,
} from '@taskledger/shared';
import { testApp as app } from './helpers.js';
import { pool, ping, query, queryIn, testUserIds, placeholdersFor } from './db.js';
import { createSession } from '../src/identity/infra/sessionStore.js';
import { realtime } from '../src/task/wiring.js';
import { config } from '../src/platform/config.js';
import { generateSigningKeyPair, signActionAs, signActionBody, signTaskBody } from './actionSigning.js';
import { signWithServerKey } from '../src/task/infra/security/serverSigningKey.js';

const isDatabaseUp = await ping();
const skip = !isDatabaseUp && 'MySQL chưa chạy';
const RUN_ID = Date.now().toString(36); // mỗi lần chạy một mã riêng, tránh trùng username
let userCounter = 0;

after(async () => {
  if (isDatabaseUp) {
    // Thứ tự xóa theo khóa ngoại: nhiệm vụ (task_members tự xóa theo, ON DELETE CASCADE) -> file
    // đính kèm -> tài khoản. Xóa tài khoản trước thì khóa ngoại chặn lại.
    // Nhật ký task_events KHÔNG xóa được: tài khoản ứng dụng chỉ có quyền INSERT, SELECT trên bảng
    // này (đúng thiết kế). Dòng nhật ký của test ở lại, không ảnh hưởng gì vì mỗi nhiệm vụ một id riêng.
    // GĐ2c: users ở schema identity, tasks và attachments ở schema task: lấy id tài khoản thử trước.
    const userIds = await testUserIds('m05x\\_%');
    if (userIds.length > 0) {
      const inUsers = `(${placeholdersFor(userIds)})`;
      await query('DELETE FROM tasks WHERE leader_id IN ' + inUsers, userIds);
      // File upload thật (GĐ8) nằm trên đĩa: xóa file trước, rồi mới xóa dòng trong database.
      const uploadedRows = await query(
        'SELECT storage_key FROM attachments WHERE owner_id IN ' + inUsers,
        userIds,
      );
      for (const uploadedRow of uploadedRows) {
        await unlink(path.join(config.uploadDir, uploadedRow.storage_key)).catch(() => {}); // file giả không có trên đĩa
      }
      await query('DELETE FROM attachments WHERE owner_id IN ' + inUsers, userIds);
    }
    await query('DELETE FROM users WHERE username LIKE ?', ['m05x\\_%']);
  }
  await pool.end();
});

// ---------- Tiện ích tạo dữ liệu thử ----------

/**
 * Tạo tài khoản đã xong thiết lập (coi như đã đổi mật khẩu tạm, bật 2FA và tạo khóa), rồi tạo sẵn
 * phiên đăng nhập, để test đi thẳng vào API nhiệm vụ mà không phải đăng nhập 2 bước mỗi lần.
 */
async function createTestUser({
  role = 'STAFF',
  clearance = 1,
  status = 'ACTIVE',
  hasPublicKey = true,
} = {}) {
  const user = {
    id: randomUUID(),
    username: `m05x_${RUN_ID}${userCounter++}`,
    role,
    publicKey: hasPublicKey ? fakeEphemeralPublicKey() : null,
    // A GĐ6: có khóa mã hóa thì có luôn khóa ký, như trình duyệt sinh cả hai ở SC03.
    ...(hasPublicKey ? generateSigningKeyPair() : { signingPublicKey: null, signingPrivateKey: null }),
  };
  await query(
    "INSERT INTO users (id, username, display_name, password_hash, must_change_password, totp_enabled, role, clearance, status, public_key, signing_public_key) VALUES (?, ?, 'Người thử nhiệm vụ', 'chua-dung-toi', FALSE, TRUE, ?, ?, ?, ?, ?)",
    [
      user.id,
      user.username,
      role,
      clearance,
      status,
      user.publicKey && JSON.stringify(user.publicKey),
      user.signingPublicKey && JSON.stringify(user.signingPublicKey),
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

/** Giao nhiệm vụ, tự ký formHash như trình duyệt (A GĐ6). Body có sẵn `signature` thì gửi y nguyên. */
const postTask = async (user, body) =>
  request(app)
    .post('/api/v1/tasks')
    .set('Cookie', user.cookie)
    .send(await signTaskBody(user, body));
const getTask = (user, taskId) => request(app).get(`/api/v1/tasks/${taskId}`).set('Cookie', user.cookie);

/** Đếm số dòng của nhiệm vụ trong tasks, task_members, task_events: kiểm tra "không để lại rác". */
async function countSavedRows(taskId) {
  const [taskCount] = await query('SELECT COUNT(*) AS total FROM tasks WHERE id = ?', [taskId]);
  const [memberCount] = await query('SELECT COUNT(*) AS total FROM task_members WHERE task_id = ?', [taskId]);
  const [eventCount] = await query('SELECT COUNT(*) AS total FROM task_events WHERE task_id = ?', [taskId]);
  return {
    tasks: Number(taskCount.total),
    members: Number(memberCount.total),
    events: Number(eventCount.total),
  };
}

/** Các dòng nhật ký của nhiệm vụ, cũ trước mới sau: [{ action, actor_id, data_hash }]. */
const findTaskEvents = taskId =>
  query('SELECT action, actor_id, data_hash FROM task_events WHERE task_id = ? ORDER BY id', [taskId]);

// ---------- GĐ1: tạo và xem nhiệm vụ ----------

test(
  'Lãnh đạo tạo nhiệm vụ: 201, ASSIGNED ngay, ghi dòng nhật ký create kèm formHash',
  { skip },
  async () => {
    const leaderUser = await createLeader();
    const staffUser = await createTestUser();
    const taskBody = buildTaskBody({ staffUsers: [staffUser] });

    const response = await postTask(leaderUser, taskBody);

    assert.equal(response.status, 201);
    assert.equal(response.body.status, 'ASSIGNED');
    assert.match(response.body.formHash, /^0x[0-9a-f]{64}$/);
    assert.deepEqual(await findTaskEvents(taskBody.id), [
      { action: 'create', actor_id: leaderUser.id, data_hash: response.body.formHash },
    ]);
  },
);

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
    memberIds: staffUsers.map(staffUser => staffUser.id),
    submitterId: staffUsers[1].id,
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

test(
  'Thành viên không hợp lệ (thiếu cấp mật, chưa có khóa, bị khóa, là Lãnh đạo): 400',
  { skip },
  async () => {
    const leaderUser = await createLeader();
    const invalidMembers = {
      'thiếu cấp mật': await createTestUser({ clearance: 1 }),
      'chưa có khóa': await createTestUser({ clearance: 3, hasPublicKey: false }),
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
  },
);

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
  assert.deepEqual(await countSavedRows(taskBody.id), { tasks: 0, members: 0, events: 0 });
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
    assert.deepEqual(await countSavedRows(taskBody.id), { tasks: 0, members: 0, events: 0 });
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
 * Đặt thẳng trạng thái trong database, bỏ qua API. Chỉ dùng cho test quyền xem (GĐ3, GĐ4) cần nhiệm
 * vụ ở một trạng thái bất kỳ. Luồng đổi trạng thái thật (qua API, có nhật ký) test ở phần GĐ6.
 */
async function setTaskStatus(taskId, status) {
  const closedAt = ['COMPLETED', 'CANCELLED'].includes(status) ? new Date() : null;
  await query('UPDATE tasks SET status = ?, closed_at = ? WHERE id = ?', [status, closedAt, taskId]);
}

/** Lãnh đạo tạo một nhiệm vụ cấp mật 2 qua API: tạo xong là ASSIGNED. */
async function createAssignedTask() {
  const leaderUser = await createLeader();
  const staffUsers = [await createTestUser({ clearance: 2 }), await createTestUser({ clearance: 3 })];
  const taskBody = buildTaskBody({ staffUsers, classification: 2 });
  assert.equal((await postTask(leaderUser, taskBody)).status, 201);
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

test('Danh sách: nhiệm vụ vừa giao hiện ngay cho cả Lãnh đạo lẫn thành viên', { skip }, async () => {
  const leaderUser = await createLeader();
  const staffUser = await createTestUser();
  await postTask(leaderUser, buildTaskBody({ staffUsers: [staffUser] }));

  assert.equal((await listTasks(leaderUser)).body.total, 1);
  assert.equal((await listTasks(staffUser)).body.total, 1);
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
  await setTaskStatus(createdIds[0], 'IN_PROGRESS');

  const firstPage = await listTasks(leaderUser);
  const secondPage = await listTasks(leaderUser, '?page=2');
  const inProgressOnly = await listTasks(leaderUser, '?status=IN_PROGRESS');

  assert.equal(firstPage.body.total, 21);
  assert.equal(firstPage.body.items.length, 20);
  assert.equal(secondPage.body.items.length, 1);
  assert.deepEqual(
    inProgressOnly.body.items.map(item => item.id),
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

test('GET /users/staff: chỉ Nhân viên đang hoạt động, có khóa, đủ cấp mật', { skip }, async () => {
  const leaderUser = await createLeader();
  const eligibleStaff = await createTestUser({ clearance: 2 });
  const notEligible = {
    'thiếu cấp mật': await createTestUser({ clearance: 1 }),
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
  assert.deepEqual(Object.keys(eligibleItem).sort(), ['clearance', 'displayName', 'id', 'publicKey']);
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
  const { findOpenTasksAbove } = await import('../src/task/infra/mysql/taskRepository.js');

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

test('Nối với M02: Quản trị viên hạ cấp mật thành viên đang làm việc cấp cao thì 409', { skip }, async () => {
  const { staffUsers, taskBody } = await createAssignedTask();
  const adminUser = await createTestUser({ role: 'ADMIN', clearance: null });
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
});

// ---------- GĐ5: các hành động một bước (bản tập trung) ----------

/** Bài nộp mã hóa ECIES bằng khóa công khai của Lãnh đạo: có thêm ephPub. */
const fakeEciesCiphertext = (plainBytes = 300) => ({
  ...fakeCiphertext(plainBytes),
  ephPub: fakeEphemeralPublicKey(),
});

/** Gọi một hành động, tự ký dataHash như trình duyệt (A GĐ6). Body có sẵn `signature` thì gửi y nguyên. */
const postAction = async (user, taskId, action, body) =>
  request(app)
    .post(`/api/v1/tasks/${taskId}/${action}`)
    .set('Cookie', user.cookie)
    .send(await signActionBody(user, taskId, action, body));
const getHistory = (user, taskId) =>
  request(app).get(`/api/v1/tasks/${taskId}/history`).set('Cookie', user.cookie);

async function findTaskRow(taskId) {
  const [taskRow] = await query('SELECT * FROM tasks WHERE id = ?', [taskId]);
  return taskRow;
}
const findTaskStatus = async taskId => (await findTaskRow(taskId)).status;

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

const ZERO_HASH = '0x' + '0'.repeat(64);

test('T2: Người nộp nhận việc thì sang IN_PROGRESS ngay, nhật ký có dòng accept', { skip }, async () => {
  const { staffUsers, taskBody } = await createAssignedTask();
  const submitter = staffUsers[0];

  const response = await postAction(submitter, taskBody.id, 'accept');

  assert.equal(response.status, 200);
  assert.equal(response.body.status, 'IN_PROGRESS');
  assert.equal(await findTaskStatus(taskBody.id), 'IN_PROGRESS');
  const [, acceptEvent] = await findTaskEvents(taskBody.id);
  assert.deepEqual(acceptEvent, { action: 'accept', actor_id: submitter.id, data_hash: ZERO_HASH });
});

test('T2: thành viên không phải Người nộp nhận việc 403; nhận lần hai 409', { skip }, async () => {
  const { staffUsers, taskBody } = await createAssignedTask();

  assert.equal((await postAction(staffUsers[1], taskBody.id, 'accept')).status, 403);
  assert.equal((await postAction(staffUsers[0], taskBody.id, 'accept')).status, 200);
  assert.equal((await postAction(staffUsers[0], taskBody.id, 'accept')).status, 409);
});

test(
  'T3: thành viên báo không làm được, lưu bản mã, bật cờ, trạng thái KHÔNG đổi (BR-04)',
  { skip },
  async () => {
    const { leaderUser, staffUsers, taskBody } = await createAssignedTask();
    const encReason = fakeCiphertext(100);

    const response = await postAction(staffUsers[1], taskBody.id, 'feedback', { encReason });

    assert.equal(response.status, 201);
    assert.equal(response.body.reasonHash, await computeReasonHash(encReason));
    assert.equal(response.body.status, 'ASSIGNED');
    const leaderView = await getTask(leaderUser, taskBody.id);
    assert.equal(leaderView.body.hasFeedback, true);
    assert.deepEqual(leaderView.body.feedbacks[0].encReason, encReason);
    const lastEvent = (await findTaskEvents(taskBody.id)).at(-1);
    assert.deepEqual(lastEvent, {
      action: 'feedback',
      actor_id: staffUsers[1].id,
      data_hash: response.body.reasonHash,
    });
  },
);

test(
  'T4: nộp thì sang SUBMITTED; làm lại rồi nộp lần 2 ra v2, bản v1 còn nguyên (BR-05)',
  { skip },
  async () => {
    const { leaderUser, staffUsers, taskBody } = await createAssignedTask();
    const submitter = staffUsers[0];
    await postAction(submitter, taskBody.id, 'accept');
    const firstContent = fakeEciesCiphertext();

    const firstResponse = await postAction(submitter, taskBody.id, 'submissions', {
      encContent: firstContent,
    });
    assert.equal(firstResponse.status, 201);
    assert.equal(firstResponse.body.version, 1);
    assert.equal(firstResponse.body.status, 'SUBMITTED');
    // Đang SUBMITTED thì không nộp chồng được: phải chờ Lãnh đạo yêu cầu làm lại
    assert.equal(
      (await postAction(submitter, taskBody.id, 'submissions', { encContent: fakeEciesCiphertext() })).status,
      409,
    );

    await postAction(leaderUser, taskBody.id, 'rework', { encReason: fakeCiphertext(50) });
    const secondResponse = await postAction(submitter, taskBody.id, 'submissions', {
      encContent: fakeEciesCiphertext(),
    });

    assert.equal(secondResponse.body.version, 2);
    assert.notEqual(firstResponse.body.submissionHash, secondResponse.body.submissionHash);
    const savedRows = await query(
      'SELECT version, enc_content FROM submissions WHERE task_id = ? ORDER BY version',
      [taskBody.id],
    );
    assert.deepEqual(
      savedRows.map(savedRow => savedRow.version),
      [1, 2],
    );
    assert.deepEqual(savedRows[0].enc_content, firstContent); // v1 không bị ghi đè
    // submissionHash tính lại được từ đúng dữ liệu: id nhiệm vụ, phiên bản, bản mã, file
    assert.equal(
      firstResponse.body.submissionHash,
      await computeSubmissionHash({
        taskId: taskBody.id,
        version: 1,
        encContent: firstContent,
        attachmentHashes: [],
      }),
    );
  },
);

test('T4: thành viên khác nộp 403; nộp khi chưa nhận việc 409; người ngoài 404', { skip }, async () => {
  const { staffUsers, taskBody } = await createAssignedTask(); // đang ASSIGNED
  const outsider = await createTestUser({ clearance: 3 });
  const body = { encContent: fakeEciesCiphertext() };

  assert.equal((await postAction(staffUsers[0], taskBody.id, 'submissions', body)).status, 409);
  await postAction(staffUsers[0], taskBody.id, 'accept');
  assert.equal((await postAction(staffUsers[1], taskBody.id, 'submissions', body)).status, 403);
  assert.equal((await postAction(outsider, taskBody.id, 'submissions', body)).status, 404);
});

test(
  'T4: file đính kèm của người khác làm hỏng bài nộp thì không lưu gì, trạng thái giữ nguyên',
  { skip },
  async () => {
    const { staffUsers, taskBody } = await createAssignedTask();
    await postAction(staffUsers[0], taskBody.id, 'accept');
    const ownAttachmentId = await createSubmissionAttachment(staffUsers[0]);
    const othersAttachmentId = await createSubmissionAttachment(staffUsers[1]);
    const eventsBefore = (await findTaskEvents(taskBody.id)).length;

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
    assert.equal(await findTaskStatus(taskBody.id), 'IN_PROGRESS');
    assert.equal((await findTaskEvents(taskBody.id)).length, eventsBefore); // không có dòng nhật ký thừa
  },
);

test(
  'T5: Lãnh đạo yêu cầu làm lại thì về IN_PROGRESS, số lần làm lại + 1; Nhân viên thì 403',
  { skip },
  async () => {
    const { leaderUser, staffUsers, taskBody } = await createAssignedTask();
    await setTaskStatus(taskBody.id, 'SUBMITTED');
    const body = { encReason: fakeCiphertext(50) };

    const staffResponse = await postAction(staffUsers[0], taskBody.id, 'rework', body);
    const leaderResponse = await postAction(leaderUser, taskBody.id, 'rework', body);

    assert.equal(staffResponse.status, 403);
    assert.equal(leaderResponse.status, 200);
    assert.equal(leaderResponse.body.reasonHash, await computeReasonHash(body.encReason));
    const taskRow = await findTaskRow(taskBody.id);
    assert.equal(taskRow.status, 'IN_PROGRESS');
    assert.equal(taskRow.rework_count, 1);
  },
);

test('T6, T7: chưa nộp thì Hoàn thành bị 409 nhưng Hủy được; Nhân viên Hủy 403', { skip }, async () => {
  const { leaderUser, staffUsers, taskBody } = await createAssignedTask();
  await setTaskStatus(taskBody.id, 'IN_PROGRESS');

  assert.equal((await postAction(leaderUser, taskBody.id, 'complete')).status, 409);
  assert.equal((await postAction(staffUsers[0], taskBody.id, 'cancel')).status, 403);
  const cancelResponse = await postAction(leaderUser, taskBody.id, 'cancel');

  assert.equal(cancelResponse.status, 200);
  assert.equal(cancelResponse.body.status, 'CANCELLED');
  assert.equal(cancelResponse.body.chatDigest, ZERO_HASH); // không có tin chat nào
  const taskRow = await findTaskRow(taskBody.id);
  assert.ok(taskRow.closed_at);
  assert.equal(taskRow.chat_count, 0);
});

test('Nhiệm vụ đã kết thúc: mọi hành động đều bị từ chối (BR-08)', { skip }, async () => {
  const { leaderUser, staffUsers, taskBody } = await createAssignedTask();
  await setTaskStatus(taskBody.id, 'COMPLETED');

  assert.equal(
    (await postAction(staffUsers[0], taskBody.id, 'feedback', { encReason: fakeCiphertext() })).status,
    409,
  );
  for (const action of ['rework', 'complete', 'cancel']) {
    const body = action === 'rework' ? { encReason: fakeCiphertext() } : undefined;
    assert.equal((await postAction(leaderUser, taskBody.id, action, body)).status, 409, action);
  }
});

// ---------- GĐ6: máy trạng thái runTaskAction và nhật ký task_events ----------

test(
  'Vòng đời đầy đủ qua API: Giao, Nhận, Nộp, Làm lại, Nộp lại, Hoàn thành; nhật ký đủ 6 dòng',
  { skip },
  async () => {
    const { leaderUser, staffUsers, taskBody } = await createAssignedTask();
    const submitter = staffUsers[0];

    await postAction(submitter, taskBody.id, 'accept');
    const firstSubmission = await postAction(submitter, taskBody.id, 'submissions', {
      encContent: fakeEciesCiphertext(),
    });
    const reworkResponse = await postAction(leaderUser, taskBody.id, 'rework', {
      encReason: fakeCiphertext(),
    });
    const secondSubmission = await postAction(submitter, taskBody.id, 'submissions', {
      encContent: fakeEciesCiphertext(),
    });
    const completeResponse = await postAction(leaderUser, taskBody.id, 'complete');

    assert.equal(completeResponse.status, 200);
    const closedTask = await findTaskRow(taskBody.id);
    assert.equal(closedTask.status, 'COMPLETED');
    assert.equal(closedTask.rework_count, 1);
    assert.equal(closedTask.chat_digest, completeResponse.body.chatDigest);

    // Nhật ký: đúng thứ tự, đúng người làm, đúng hash của từng bước.
    assert.deepEqual(await findTaskEvents(taskBody.id), [
      { action: 'create', actor_id: leaderUser.id, data_hash: closedTask.form_hash },
      { action: 'accept', actor_id: submitter.id, data_hash: ZERO_HASH },
      { action: 'submit', actor_id: submitter.id, data_hash: firstSubmission.body.submissionHash },
      { action: 'rework', actor_id: leaderUser.id, data_hash: reworkResponse.body.reasonHash },
      { action: 'submit', actor_id: submitter.id, data_hash: secondSubmission.body.submissionHash },
      { action: 'complete', actor_id: leaderUser.id, data_hash: completeResponse.body.chatDigest },
    ]);

    // Cả Nhân viên (đã kết thúc vẫn xem được lịch sử) lẫn Lãnh đạo đều đọc được nhật ký qua API, kèm tên.
    const historyResponse = await getHistory(submitter, taskBody.id);
    assert.equal(historyResponse.status, 200);
    assert.deepEqual(
      historyResponse.body.items.map(item => item.action),
      ['create', 'accept', 'submit', 'rework', 'submit', 'complete'],
    );
    assert.equal(historyResponse.body.items[0].actorName, 'Người thử nhiệm vụ');
    assert.equal((await getHistory(await createTestUser({ clearance: 3 }), taskBody.id)).status, 404);
  },
);

test('Nghiệm thu 4: chuyển sai bảng bị từ chối, không đổi gì, không ghi nhật ký', { skip }, async () => {
  const { leaderUser, taskBody } = await createAssignedTask();
  const eventsBefore = await findTaskEvents(taskBody.id);

  const response = await postAction(leaderUser, taskBody.id, 'complete'); // ASSIGNED -> COMPLETED: sai

  assert.equal(response.status, 409);
  assert.equal(await findTaskStatus(taskBody.id), 'ASSIGNED');
  assert.deepEqual(await findTaskEvents(taskBody.id), eventsBefore);
});

test('Hai yêu cầu làm lại gửi CÙNG LÚC: chỉ một cái thành công, không cộng 2 lần', { skip }, async () => {
  const { leaderUser, taskBody } = await createAssignedTask();
  await setTaskStatus(taskBody.id, 'SUBMITTED');
  const body = { encReason: fakeCiphertext() };

  // FOR UPDATE buộc yêu cầu sau chờ yêu cầu trước COMMIT, rồi đọc ra IN_PROGRESS và bị 409.
  const responses = await Promise.all([
    postAction(leaderUser, taskBody.id, 'rework', body),
    postAction(leaderUser, taskBody.id, 'rework', body),
  ]);

  assert.deepEqual(responses.map(response => response.status).sort(), [200, 409]);
  assert.equal((await findTaskRow(taskBody.id)).rework_count, 1);
  const reworkEvents = (await findTaskEvents(taskBody.id)).filter(event => event.action === 'rework');
  assert.equal(reworkEvents.length, 1);
});

test(
  'Nhật ký chỉ ghi thêm: tài khoản ứng dụng không UPDATE, không DELETE được task_events',
  { skip },
  async () => {
    const { taskBody } = await createAssignedTask();

    // Kể cả code server có lỗi hay bị chiếm quyền, câu lệnh sửa nhật ký cũng bị MySQL từ chối.
    await assert.rejects(
      query('UPDATE task_events SET data_hash = ? WHERE task_id = ?', [ZERO_HASH, taskBody.id]),
      error => error.code === 'ER_TABLEACCESS_DENIED_ERROR',
    );
    await assert.rejects(
      query('DELETE FROM task_events WHERE task_id = ?', [taskBody.id]),
      error => error.code === 'ER_TABLEACCESS_DENIED_ERROR',
    );
    assert.equal((await findTaskEvents(taskBody.id)).length, 1);
  },
);

// ---------- A GĐ5: chuỗi hash của nhật ký ----------

/** Dòng nhật ký ngay trước một id trong bảng CHUNG (có thể thuộc nhiệm vụ khác). */
async function findPreviousEventRow(eventId) {
  const [previousRow] = await query(
    'SELECT entry_hash FROM task_events WHERE id < ? ORDER BY id DESC LIMIT 1',
    [eventId],
  );
  return previousRow ?? null;
}

test(
  'Chuỗi hash: mỗi dòng móc vào dòng ngay trước, entry_hash tính lại đúng, lịch sử trả về cả hai hash',
  { skip },
  async () => {
    const { leaderUser, staffUsers, taskBody } = await createAssignedTask();
    await postAction(staffUsers[0], taskBody.id, 'accept');
    await postAction(staffUsers[0], taskBody.id, 'submissions', { encContent: fakeEciesCiphertext() });

    const eventRows = await query(
      `SELECT id, task_id, action, actor_id, data_hash, signature, signed_at, prev_hash, entry_hash, created_at
       FROM task_events WHERE task_id = ? ORDER BY id`,
      [taskBody.id],
    );
    assert.deepEqual(
      eventRows.map(eventRow => eventRow.action),
      ['create', 'accept', 'submit'],
    );
    for (const eventRow of eventRows) {
      // prev_hash phải đúng entry_hash của dòng liền trước trong bảng chung (hoặc 0 nếu là dòng đầu).
      const previousRow = await findPreviousEventRow(eventRow.id);
      assert.equal(eventRow.prev_hash, previousRow?.entry_hash ?? GENESIS_PREV_HASH);
      // Đọc ra từ MySQL rồi tính lại vẫn đúng từng bit: created_at giữ đủ mili giây.
      const recomputedHash = await computeTaskEventHash({
        prevHash: eventRow.prev_hash,
        taskId: eventRow.task_id,
        action: eventRow.action,
        actorId: eventRow.actor_id,
        dataHash: eventRow.data_hash,
        createdAt: eventRow.created_at,
        signature: eventRow.signature, // GĐ6: chữ ký cũng nằm trong entry_hash
        signedAt: eventRow.signed_at,
      });
      assert.equal(recomputedHash, eventRow.entry_hash);
    }

    const historyResponse = await request(app)
      .get(`/api/v1/tasks/${taskBody.id}/history`)
      .set('Cookie', leaderUser.cookie);
    assert.equal(historyResponse.status, 200);
    assert.deepEqual(
      historyResponse.body.items.map(item => item.entryHash),
      eventRows.map(eventRow => eventRow.entry_hash),
    );
    assert.equal(historyResponse.body.items[1].prevHash, eventRows[1].prev_hash);
  },
);

test(
  'Chuỗi hash: nhiều nhiệm vụ giao CÙNG LÚC vẫn ra một chuỗi thẳng, không rẽ nhánh; Quản trị viên kiểm thấy ok',
  { skip },
  async () => {
    const adminUser = await createTestUser({ role: 'ADMIN', clearance: null });
    // 6 Lãnh đạo giao việc cùng một lúc: khóa đầu chuỗi buộc họ xếp hàng ghi nhật ký.
    const setups = await Promise.all(
      Array.from({ length: 6 }, async () => {
        const leaderUser = await createLeader();
        const staffUsers = [await createTestUser({ clearance: 2 })];
        return { leaderUser, taskBody: buildTaskBody({ staffUsers, classification: 2 }) };
      }),
    );
    const responses = await Promise.all(
      setups.map(({ leaderUser, taskBody }) => postTask(leaderUser, taskBody)),
    );
    assert.deepEqual(
      responses.map(response => response.status),
      Array(6).fill(201),
    );

    const verifyResponse = await request(app)
      .get('/api/v1/admin/task-events/verify')
      .set('Cookie', adminUser.cookie);
    assert.equal(verifyResponse.status, 200);
    assert.equal(verifyResponse.body.ok, true, JSON.stringify(verifyResponse.body.brokenAt));
    assert.ok(verifyResponse.body.checkedCount >= 6);

    // Đầu chuỗi trỏ đúng vào dòng cuối của bảng.
    const [chainHead] = await query('SELECT last_event_id, last_entry_hash FROM task_event_chain_head');
    const [lastRow] = await query('SELECT id, entry_hash FROM task_events ORDER BY id DESC LIMIT 1');
    assert.equal(Number(chainHead.last_event_id), Number(lastRow.id));
    assert.equal(chainHead.last_entry_hash, lastRow.entry_hash);
  },
);

test('Kiểm chuỗi hash: chỉ Quản trị viên (Lãnh đạo, Nhân viên 403)', { skip }, async () => {
  const leaderUser = await createLeader();
  const staffUser = await createTestUser({ clearance: 1 });
  for (const user of [leaderUser, staffUser]) {
    const response = await request(app).get('/api/v1/admin/task-events/verify').set('Cookie', user.cookie);
    assert.equal(response.status, 403);
  }
});

test('Đầu chuỗi: tài khoản ứng dụng không xóa được, không chèn thêm được', { skip }, async () => {
  await assert.rejects(
    query('DELETE FROM task_event_chain_head'),
    error => error.code === 'ER_TABLEACCESS_DENIED_ERROR',
  );
  await assert.rejects(
    query('INSERT INTO task_event_chain_head VALUES (2, 0, ?)', [ZERO_HASH]),
    error => error.code === 'ER_TABLEACCESS_DENIED_ERROR',
  );
});

// ---------- A GĐ6: chữ ký hành động ----------

const countFeedbacks = async taskId =>
  Number((await query('SELECT COUNT(*) AS total FROM task_feedbacks WHERE task_id = ?', [taskId]))[0].total);

test('Chữ ký: mỗi dòng nhật ký có chữ ký của chính người làm, lịch sử trả về chữ ký', { skip }, async () => {
  const { leaderUser, staffUsers, taskBody } = await createAssignedTask();
  assert.equal((await postAction(staffUsers[0], taskBody.id, 'accept')).status, 200);
  const historyResponse = await getHistory(leaderUser, taskBody.id);
  for (const item of historyResponse.body.items) {
    assert.match(item.signature, /^[A-Za-z0-9+/]{86}==$/); // 64 byte base64
    assert.ok(item.signedAt);
  }
});

test('Chữ ký: thiếu chữ ký thì 400, không đổi trạng thái', { skip }, async () => {
  const { staffUsers, taskBody } = await createAssignedTask();
  const response = await request(app)
    .post(`/api/v1/tasks/${taskBody.id}/accept`)
    .set('Cookie', staffUsers[0].cookie)
    .send({});
  assert.equal(response.status, 400);
  assert.equal(await findTaskStatus(taskBody.id), 'ASSIGNED');
});

test('Chữ ký: server (hay ai đó) ký THAY người làm thì 400 INVALID_SIGNATURE', { skip }, async () => {
  const { staffUsers, taskBody } = await createAssignedTask();
  // Thành viên thứ hai ký câu "nhận việc" rồi gửi dưới phiên của Người nộp: câu server dựng lại có
  // actorId là Người nộp, khóa công khai là của Người nộp, nên chữ ký không khớp.
  const forgedSignature = signActionAs(
    { ...staffUsers[1], id: staffUsers[0].id },
    { taskId: taskBody.id, action: 'accept', dataHash: ZERO_HASH },
  );
  const response = await postAction(staffUsers[0], taskBody.id, 'accept', { signature: forgedSignature });
  assert.equal(response.status, 400);
  assert.equal(response.body.error.code, 'INVALID_SIGNATURE');
  assert.equal(await findTaskStatus(taskBody.id), 'ASSIGNED');
  assert.equal((await findTaskEvents(taskBody.id)).length, 1); // chỉ có dòng giao việc
});

test('Chữ ký: ký lý do A nhưng gửi lý do B thì 400, phản hồi KHÔNG được lưu', { skip }, async () => {
  const { staffUsers, taskBody } = await createAssignedTask();
  const signedReason = fakeCiphertext();
  const signature = signActionAs(staffUsers[1], {
    taskId: taskBody.id,
    action: 'feedback',
    dataHash: await computeReasonHash(signedReason),
  });
  const response = await postAction(staffUsers[1], taskBody.id, 'feedback', {
    encReason: fakeCiphertext(), // bản mã khác
    signature,
  });
  assert.equal(response.status, 400);
  assert.equal(response.body.error.code, 'INVALID_SIGNATURE');
  // Phản hồi đã được INSERT ở bước 3 rồi bị rollback cùng transaction: không còn dấu vết.
  assert.equal(await countFeedbacks(taskBody.id), 0);
  assert.equal(Boolean((await findTaskRow(taskBody.id)).has_feedback), false);
});

test(
  'Chữ ký: Lãnh đạo ký form rồi form bị tráo Người nộp trên đường đi thì 400, không tạo gì',
  { skip },
  async () => {
    const leaderUser = await createLeader();
    const staffUsers = [await createTestUser({ clearance: 2 }), await createTestUser({ clearance: 2 })];
    const taskBody = buildTaskBody({ staffUsers, classification: 2 });
    const { signature } = await signTaskBody(leaderUser, taskBody);
    const tamperedBody = { ...taskBody, submitterId: staffUsers[1].id, signature };
    const response = await postTask(leaderUser, tamperedBody);
    assert.equal(response.status, 400);
    assert.equal(response.body.error.code, 'INVALID_SIGNATURE');
    assert.deepEqual(await countSavedRows(taskBody.id), { tasks: 0, members: 0, events: 0 });
  },
);

test('Chữ ký: ký quá 5 phút trước thì 400 SIGNATURE_EXPIRED', { skip }, async () => {
  const { staffUsers, taskBody } = await createAssignedTask();
  const oldSignature = signActionAs(staffUsers[0], {
    taskId: taskBody.id,
    action: 'accept',
    dataHash: ZERO_HASH,
    signedAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
  });
  const response = await postAction(staffUsers[0], taskBody.id, 'accept', { signature: oldSignature });
  assert.equal(response.status, 400);
  assert.equal(response.body.error.code, 'SIGNATURE_EXPIRED');
});

test(
  'Chữ ký: gửi lại y nguyên một phản hồi đã ký (phát lại) thì 409, chỉ ghi một lần',
  { skip },
  async () => {
    const { staffUsers, taskBody } = await createAssignedTask();
    const signedBody = await signActionBody(staffUsers[0], taskBody.id, 'feedback', {
      encReason: fakeCiphertext(),
    });
    assert.equal((await postAction(staffUsers[0], taskBody.id, 'feedback', signedBody)).status, 201);
    const replayResponse = await postAction(staffUsers[0], taskBody.id, 'feedback', signedBody);
    assert.equal(replayResponse.status, 409);
    assert.equal(replayResponse.body.error.code, 'SIGNATURE_REUSED');
    assert.equal(await countFeedbacks(taskBody.id), 1);
  },
);

test(
  'Chữ ký: tài khoản chưa có khóa ký (tạo khóa trước GĐ6) thì 409 SIGNING_KEY_MISSING',
  { skip },
  async () => {
    const { staffUsers, taskBody } = await createAssignedTask();
    const submitter = staffUsers[0];
    const signedBody = await signActionBody(submitter, taskBody.id, 'accept', {});
    // Tài khoản ứng dụng có quyền UPDATE users: giả lập tài khoản cũ bằng cách bỏ khóa ký.
    await query('UPDATE users SET signing_public_key = NULL WHERE id = ?', [submitter.id]);
    const response = await postAction(submitter, taskBody.id, 'accept', signedBody);
    assert.equal(response.status, 409);
    assert.equal(response.body.error.code, 'SIGNING_KEY_MISSING');
  },
);

// ---------- A GĐ7: biên nhận do server ký và mốc neo ----------

/** Kiểm chữ ký server bằng khóa công khai lấy từ GET /server-key, đúng như trình duyệt sẽ làm. */
async function isSignedByPublishedServerKey(statement, signatureBase64) {
  const keyResponse = await request(app).get('/api/v1/server-key');
  return verify(
    'sha256',
    Buffer.from(statement, 'utf8'),
    { key: createPublicKey({ key: keyResponse.body.publicKey, format: 'jwk' }), dsaEncoding: 'ieee-p1363' },
    Buffer.from(signatureBase64, 'base64'),
  );
}

const fetchAnchor = adminUser =>
  request(app).get('/api/v1/admin/task-events/anchor').set('Cookie', adminUser.cookie);
const verifyAnchor = (adminUser, anchor) =>
  request(app).post('/api/v1/admin/task-events/anchor/verify').set('Cookie', adminUser.cookie).send(anchor);

test('Khóa server: công khai không cần đăng nhập, keyId đúng là SHA-256 của khóa', { skip }, async () => {
  const response = await request(app).get('/api/v1/server-key');
  assert.equal(response.status, 200);
  assert.deepEqual(Object.keys(response.body.publicKey).sort(), ['crv', 'kty', 'x', 'y']);
  assert.equal(response.body.keyId, await serverKeyIdFor(response.body.publicKey));
});

test(
  'Biên nhận: giao việc và mọi hành động đều trả biên nhận có chữ ký server, khớp dòng nhật ký',
  { skip },
  async () => {
    const leaderUser = await createLeader();
    const staffUser = await createTestUser();
    const taskBody = buildTaskBody({ staffUsers: [staffUser] });
    const createResponse = await postTask(leaderUser, taskBody);
    const acceptResponse = await postAction(staffUser, taskBody.id, 'accept');
    const keyId = (await request(app).get('/api/v1/server-key')).body.keyId;

    for (const [receipt, expected] of [
      [
        createResponse.body.receipt,
        { action: 'create', actorId: leaderUser.id, dataHash: createResponse.body.formHash },
      ],
      [acceptResponse.body.receipt, { action: 'accept', actorId: staffUser.id, dataHash: ZERO_HASH }],
    ]) {
      assert.equal(receipt.taskId, taskBody.id);
      assert.equal(receipt.action, expected.action);
      assert.equal(receipt.actorId, expected.actorId);
      assert.equal(receipt.dataHash, expected.dataHash);
      assert.equal(receipt.keyId, keyId);
      assert.equal(
        await isSignedByPublishedServerKey(buildEventReceiptStatement(receipt), receipt.signature),
        true,
      );
      const [eventRow] = await query('SELECT entry_hash, created_at FROM task_events WHERE id = ?', [
        receipt.eventId,
      ]);
      assert.equal(receipt.entryHash, eventRow.entry_hash);
      assert.equal(receipt.createdAt, eventRow.created_at.toISOString());
    }
    // Sửa một trường của biên nhận (ví dụ tự nhận là Lãnh đạo đã làm): chữ ký không còn khớp.
    const forgedReceipt = { ...acceptResponse.body.receipt, actorId: leaderUser.id };
    assert.equal(
      await isSignedByPublishedServerKey(buildEventReceiptStatement(forgedReceipt), forgedReceipt.signature),
      false,
    );
  },
);

test('Biên nhận: hành động bị từ chối thì không có biên nhận', { skip }, async () => {
  const { staffUsers, taskBody } = await createAssignedTask();
  const response = await postAction(staffUsers[1], taskBody.id, 'accept'); // không phải Người nộp
  assert.equal(response.status, 403);
  assert.equal(response.body.receipt, undefined);
});

test('Lịch sử trả khóa ký công khai của người làm, để trình duyệt tự kiểm chữ ký', { skip }, async () => {
  const { leaderUser, taskBody } = await createAssignedTask();
  const historyResponse = await getHistory(leaderUser, taskBody.id);
  assert.deepEqual(historyResponse.body.items[0].actorSigningPublicKey, leaderUser.signingPublicKey);
});

test('Mốc neo: xuất ra đúng đầu chuỗi, có chữ ký server; nạp lại ngay thì khớp', { skip }, async () => {
  const adminUser = await createTestUser({ role: 'ADMIN', clearance: null });
  await createAssignedTask();
  const anchorResponse = await fetchAnchor(adminUser);
  assert.equal(anchorResponse.status, 200);
  const anchor = anchorResponse.body;
  const [chainHead] = await query('SELECT last_event_id, last_entry_hash FROM task_event_chain_head');
  assert.equal(anchor.lastEventId, Number(chainHead.last_event_id));
  assert.equal(anchor.lastEntryHash, chainHead.last_entry_hash);
  assert.equal(await isSignedByPublishedServerKey(buildChainAnchorStatement(anchor), anchor.signature), true);

  await createAssignedTask(); // chuỗi dài thêm sau mốc neo: mốc neo cũ vẫn phải khớp
  const verifyResponse = await verifyAnchor(adminUser, anchor);
  assert.equal(verifyResponse.status, 200);
  assert.equal(verifyResponse.body.ok, true, verifyResponse.body.message);
  assert.ok(verifyResponse.body.eventsSinceAnchor >= 1);
});

test('Mốc neo: file bị sửa, khóa lạ, dòng không còn, hash khác đều bị báo', { skip }, async () => {
  const adminUser = await createTestUser({ role: 'ADMIN', clearance: null });
  await createAssignedTask();
  const anchor = (await fetchAnchor(adminUser)).body;

  // Sửa hash trong file mà không ký lại được (không có khóa server).
  const editedFile = { ...anchor, lastEntryHash: '0x' + 'a'.repeat(64) };
  assert.equal((await verifyAnchor(adminUser, editedFile)).body.reason, 'BAD_SIGNATURE');

  // Ký bằng khóa khác.
  assert.equal(
    (await verifyAnchor(adminUser, { ...anchor, keyId: '0x' + 'b'.repeat(64) })).body.reason,
    'UNKNOWN_KEY',
  );

  // Hai trường hợp "database đã bị viết lại" sau khi xuất mốc neo. Trigger chặn sửa thật, nên giả lập
  // ngược lại: một mốc neo THẬT (server ký) ghi hash khác với dòng hiện có, hoặc trỏ tới dòng đã mất.
  const signAnchor = async anchorFields => ({
    ...anchorFields,
    signature: await signWithServerKey(buildChainAnchorStatement(anchorFields)),
  });
  const anchorFields = { ...anchor };
  delete anchorFields.signature; // ký lại từ đầu bằng khóa server
  const rewrittenResponse = await verifyAnchor(
    adminUser,
    await signAnchor({ ...anchorFields, lastEntryHash: '0x' + 'c'.repeat(64) }),
  );
  assert.equal(rewrittenResponse.body.ok, false);
  assert.equal(rewrittenResponse.body.reason, 'ANCHOR_MISMATCH');
  const missingResponse = await verifyAnchor(
    adminUser,
    await signAnchor({ ...anchorFields, lastEventId: anchor.lastEventId + 1_000_000 }),
  );
  assert.equal(missingResponse.body.reason, 'ANCHOR_EVENT_MISSING');
});

test('Mốc neo: chỉ Quản trị viên; file sai định dạng 400', { skip }, async () => {
  const adminUser = await createTestUser({ role: 'ADMIN', clearance: null });
  const leaderUser = await createLeader();
  assert.equal((await fetchAnchor(leaderUser)).status, 403);
  assert.equal((await verifyAnchor(leaderUser, {})).status, 403);
  const anchor = (await fetchAnchor(adminUser)).body;
  assert.equal((await verifyAnchor(adminUser, { ...anchor, extra: 1 })).status, 400);
  assert.equal((await verifyAnchor(adminUser, { ...anchor, signature: 'abc' })).status, 400);
});

test('Thông báo realtime: nộp bài thì báo Lãnh đạo, chỉ gửi mã, không gửi nội dung', { skip }, async () => {
  const { leaderUser, staffUsers, taskBody } = await createAssignedTask();
  await postAction(staffUsers[0], taskBody.id, 'accept');
  const notifications = [];
  const roomBroadcasts = [];
  const realNotifyUser = realtime.notifyUser;
  const realBroadcastToTask = realtime.broadcastToTask;
  realtime.notifyUser = async (userId, notification) => void notifications.push({ userId, notification });
  realtime.broadcastToTask = async (_taskId, message) => void roomBroadcasts.push(message);

  try {
    await postAction(staffUsers[0], taskBody.id, 'submissions', { encContent: fakeEciesCiphertext() });
  } finally {
    realtime.notifyUser = realNotifyUser;
    realtime.broadcastToTask = realBroadcastToTask;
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

test('Thông báo realtime: giao nhiệm vụ thì báo mọi thành viên ASSIGNED', { skip }, async () => {
  const leaderUser = await createLeader();
  const staffUsers = [await createTestUser(), await createTestUser()];
  const notifiedUserIds = [];
  const realNotifyUser = realtime.notifyUser;
  realtime.notifyUser = async (userId, notification) => {
    if (notification.kind === 'ASSIGNED') notifiedUserIds.push(userId);
  };

  try {
    await postTask(leaderUser, buildTaskBody({ staffUsers }));
  } finally {
    realtime.notifyUser = realNotifyUser;
  }
  assert.deepEqual(notifiedUserIds.sort(), staffUsers.map(staffUser => staffUser.id).sort());
});

// ---------- GĐ7: Lãnh đạo xem bài nộp, kho lưu trữ ----------

const getSubmissions = (user, taskId) =>
  request(app).get(`/api/v1/tasks/${taskId}/submissions`).set('Cookie', user.cookie);
const getArchive = (user, queryString = '') =>
  request(app).get(`/api/v1/archive${queryString}`).set('Cookie', user.cookie);

/** Nhiệm vụ đang làm, Người nộp đã nộp một phiên bản kèm một file. */
async function createTaskWithSubmission() {
  const assigned = await createAssignedTask();
  await postAction(assigned.staffUsers[0], assigned.taskBody.id, 'accept');
  const attachmentId = await createSubmissionAttachment(assigned.staffUsers[0]);
  const submission = await postAction(assigned.staffUsers[0], assigned.taskBody.id, 'submissions', {
    encContent: fakeEciesCiphertext(),
    attachmentIds: [attachmentId],
  });
  return { ...assigned, submission: submission.body, attachmentId };
}

test('Lãnh đạo xem bài nộp, kèm file, có ghi SUBMISSION_OPENED', { skip }, async () => {
  const { leaderUser, taskBody, submission, attachmentId } = await createTaskWithSubmission();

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

test('Người nộp, thành viên khác, Lãnh đạo khác xem bài nộp: 404', { skip }, async () => {
  const { staffUsers, taskBody } = await createTaskWithSubmission();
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
  const { runOverdueCheck } = (await import('../src/task/index.js')).overdueService;
  const notifications = [];
  const realNotifyUser = realtime.notifyUser;
  realtime.notifyUser = async (userId, notification) => void notifications.push({ userId, notification });
  try {
    await runOverdueCheck();
  } finally {
    realtime.notifyUser = realNotifyUser;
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

test('Quá hạn: không báo nhiệm vụ chưa quá hạn hoặc đã kết thúc', { skip }, async () => {
  const notYetDue = await createAssignedTask();
  const completed = await createAssignedTask();
  const cancelled = await createAssignedTask();
  for (const closedTask of [completed, cancelled]) await moveDeadlineToPast(closedTask.taskBody.id);
  await setTaskStatus(completed.taskBody.id, 'COMPLETED');
  await setTaskStatus(cancelled.taskBody.id, 'CANCELLED');

  for (const { taskBody } of [notYetDue, completed, cancelled]) {
    assert.deepEqual(await runOverdueCheckCollecting(taskBody.id), [], taskBody.id);
  }
});

test('Quá hạn: hai lượt chạy cùng lúc vẫn chỉ báo một lần', { skip }, async () => {
  const { taskBody } = await createAssignedTask();
  await moveDeadlineToPast(taskBody.id);
  const { claimOverdueNotification } = await import('../src/task/infra/mysql/taskRepository.js');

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

    // Quét MỌI cột kiểu chữ và JSON của MỌI bảng trong CẢ HAI schema (GĐ2c: identity và task). Tên
    // bảng, tên cột lấy từ information_schema (không phải dữ liệu người dùng) nên ghép vào câu SQL được;
    // giá trị cần tìm vẫn truyền bằng dấu ?. Đây là file test, không thuộc server/src nên không vi
    // phạm M05-R13.
    const tablesContainingSecret = [];
    let scannedColumnCount = 0;
    for (const schema of ['identity', 'task']) {
      const columnRows = await queryIn(
        schema,
        "SELECT TABLE_NAME AS table_name, COLUMN_NAME AS column_name FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND DATA_TYPE IN ('char', 'varchar', 'text', 'mediumtext', 'longtext', 'json')",
      );
      scannedColumnCount += columnRows.length;
      for (const { table_name: tableName, column_name: columnName } of columnRows) {
        const [{ total }] = await queryIn(
          schema,
          'SELECT COUNT(*) AS total FROM `' + tableName + '` WHERE CAST(`' + columnName + '` AS CHAR) LIKE ?',
          ['%' + secretSentence + '%'],
        );
        if (Number(total) > 0) tablesContainingSecret.push(`${tableName}.${columnName}`);
      }
    }
    assert.ok(scannedColumnCount > 10, 'phải quét được các cột của database');

    assert.deepEqual(tablesContainingSecret, []);
  },
);

// ---------- A GĐ10: Quản trị viên cấp lại khóa khi người dùng mất thiết bị ----------

const resetKeysAs = (adminUser, targetUserId) =>
  request(app).post(`/api/v1/admin/users/${targetUserId}/reset-keys`).set('Cookie', adminUser.cookie);

test(
  'A GĐ10: cấp lại khóa thì người dùng tạo được khóa mới, chữ ký cũ vẫn kiểm bằng khóa cũ',
  { skip },
  async () => {
    const { staffUsers, taskBody } = await createAssignedTask();
    const submitter = staffUsers[0];
    const adminUser = await createTestUser({ role: 'ADMIN', clearance: null, hasPublicKey: false });
    // Nhận việc bằng khóa ký CŨ.
    assert.equal((await postAction(submitter, taskBody.id, 'accept', {})).status, 200);
    const oldSigningPublicKey = submitter.signingPublicKey;

    const resetResponse = await resetKeysAs(adminUser, submitter.id);
    assert.equal(resetResponse.status, 200);
    assert.equal(resetResponse.body.user.hasKeys, false);
    // Khóa cũ được cất vào bảng chỉ-thêm, users không còn khóa nào.
    const [retiredRow] = await query('SELECT * FROM retired_user_keys WHERE user_id = ?', [submitter.id]);
    assert.deepEqual(retiredRow.signing_public_key, oldSigningPublicKey);
    assert.equal(retiredRow.retired_by, adminUser.id);
    const [userRow] = await query('SELECT public_key, signing_public_key FROM users WHERE id = ?', [
      submitter.id,
    ]);
    assert.deepEqual(userRow, { public_key: null, signing_public_key: null });
    // Mọi phiên của người đó bị kết thúc: người đang cầm thiết bị bị mất phải đăng nhập lại.
    assert.equal((await getHistory(submitter, taskBody.id)).status, 401);

    // Đăng nhập lại trên thiết bị mới, tạo cặp khóa mới (PUT /me/keys lại ghi được).
    submitter.cookie = `tl_at=${(await createSession(submitter.id)).access}`;
    Object.assign(submitter, generateSigningKeyPair());
    const newEncryptionKey = generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({
      format: 'jwk',
    });
    const putKeysResponse = await request(app)
      .put('/api/v1/me/keys')
      .set('Cookie', submitter.cookie)
      .send({ publicKey: newEncryptionKey, signingPublicKey: submitter.signingPublicKey });
    assert.equal(putKeysResponse.status, 201);

    // Hành động sau đó ký bằng khóa MỚI và được server nhận.
    const submitResponse = await postAction(submitter, taskBody.id, 'submissions', {
      encContent: fakeEciesCiphertext(),
    });
    assert.equal(submitResponse.status, 201);

    // Lịch sử: dòng "accept" trả khóa cũ, dòng "submit" trả khóa mới. Mỗi chữ ký kiểm đúng bằng khóa đi kèm.
    const historyItems = (await getHistory(submitter, taskBody.id)).body.items;
    const acceptItem = historyItems.find(item => item.action === 'accept');
    const submitItem = historyItems.find(item => item.action === 'submit');
    assert.deepEqual(acceptItem.actorSigningPublicKey, oldSigningPublicKey);
    assert.deepEqual(submitItem.actorSigningPublicKey, submitter.signingPublicKey);
    for (const historyItem of [acceptItem, submitItem]) {
      const statement = buildActionStatement({
        taskId: taskBody.id,
        action: historyItem.action,
        actorId: submitter.id,
        dataHash: historyItem.dataHash,
        signedAt: historyItem.signedAt,
      });
      const isValid = verify(
        'sha256',
        Buffer.from(statement, 'utf8'),
        {
          key: createPublicKey({ key: historyItem.actorSigningPublicKey, format: 'jwk' }),
          dsaEncoding: 'ieee-p1363',
        },
        Buffer.from(historyItem.signature, 'base64'),
      );
      assert.equal(isValid, true, `chữ ký dòng ${historyItem.action}`);
    }
  },
);

test(
  'A GĐ10: cấp lại khóa cho tài khoản chưa có khóa: 409; chỉ Quản trị viên được gọi',
  { skip },
  async () => {
    const adminUser = await createTestUser({ role: 'ADMIN', clearance: null, hasPublicKey: false });
    const userWithoutKeys = await createTestUser({ hasPublicKey: false });
    const response = await resetKeysAs(adminUser, userWithoutKeys.id);
    assert.equal(response.status, 409);
    assert.equal(response.body.error.code, 'KEYS_NOT_SET');
    const leaderUser = await createLeader();
    assert.equal((await resetKeysAs(leaderUser, userWithoutKeys.id)).status, 403);
    assert.equal((await resetKeysAs(adminUser, 'khong-phai-uuid')).status, 404);
  },
);

test('A GĐ10: tài khoản ứng dụng không sửa, không xóa được khóa đã thôi dùng', { skip }, async () => {
  const adminUser = await createTestUser({ role: 'ADMIN', clearance: null, hasPublicKey: false });
  const staffUser = await createTestUser();
  assert.equal((await resetKeysAs(adminUser, staffUser.id)).status, 200);
  // Không có quyền UPDATE, DELETE trên bảng này (trigger chặn thêm cả root, xem database/07).
  await assert.rejects(
    query('UPDATE retired_user_keys SET signing_public_key = NULL WHERE user_id = ?', [staffUser.id]),
    /denied/i,
  );
  await assert.rejects(query('DELETE FROM retired_user_keys WHERE user_id = ?', [staffUser.id]), /denied/i);
});

// ---------- Giao diện 2.0, SC06B: số liệu tổng quan và lịch hạn chót ----------

const getStats = user => request(app).get('/api/v1/tasks/stats').set('Cookie', user.cookie);
const getDeadlines = (user, from, to) =>
  request(app)
    .get('/api/v1/tasks/deadlines')
    .query({ from: from.toISOString(), to: to.toISOString() })
    .set('Cookie', user.cookie);
const daysFromNow = days => new Date(Date.now() + days * 24 * 3600 * 1000);

test('Tổng quan: đếm theo trạng thái, cấp mật, quá hạn; chỉ việc của chính mình', { skip }, async () => {
  const leaderUser = await createLeader();
  const staffUser = await createTestUser({ clearance: 3 });
  const outsiderStaff = await createTestUser({ clearance: 3 });
  const taskIds = [];
  for (const classification of [1, 2, 3]) {
    const taskBody = buildTaskBody({ staffUsers: [staffUser], classification });
    assert.equal((await postTask(leaderUser, taskBody)).status, 201);
    taskIds.push(taskBody.id);
  }
  await setTaskStatus(taskIds[0], 'IN_PROGRESS');
  await setTaskStatus(taskIds[2], 'COMPLETED'); // hoàn thành trước hạn chót: đúng hạn
  // Đẩy hạn chót của việc đang làm về quá khứ: thành quá hạn.
  await query('UPDATE tasks SET deadline = ? WHERE id = ?', [daysFromNow(-1), taskIds[0]]);

  const leaderStats = (await getStats(leaderUser)).body;
  assert.equal(leaderStats.total, 3);
  assert.deepEqual(leaderStats.byStatus, {
    ASSIGNED: 1,
    IN_PROGRESS: 1,
    SUBMITTED: 0,
    COMPLETED: 1,
    CANCELLED: 0,
  });
  assert.deepEqual(leaderStats.byClassification, { 1: 1, 2: 1, 3: 0 }); // chỉ đếm việc đang mở
  assert.equal(leaderStats.overdue, 1);
  assert.equal(leaderStats.completed, 1);
  assert.equal(leaderStats.completedOnTime, 1);

  const staffStats = (await getStats(staffUser)).body;
  assert.equal(staffStats.total, 3);
  // BR-07: Nhân viên không được biết hạn chót của việc đã kết thúc, nên không có tỉ lệ đúng hạn.
  assert.equal(staffStats.completedOnTime, undefined);

  assert.equal((await getStats(outsiderStaff)).body.total, 0);
});

test('Lịch hạn chót: chỉ việc đang mở trong khoảng ngày, kèm keyWrap của người xem', { skip }, async () => {
  const { leaderUser, staffUsers, taskBody } = await createAssignedTask(); // hạn chót 1 ngày sau
  const closedTaskBody = buildTaskBody({ staffUsers: [staffUsers[0]] });
  await postTask(leaderUser, closedTaskBody);
  await setTaskStatus(closedTaskBody.id, 'CANCELLED');

  const leaderCalendar = await getDeadlines(leaderUser, daysFromNow(-1), daysFromNow(7));
  assert.equal(leaderCalendar.status, 200);
  assert.deepEqual(
    leaderCalendar.body.items.map(item => item.id),
    [taskBody.id],
  );
  assert.deepEqual(leaderCalendar.body.items[0].keyWrap, taskBody.leaderKeyWrap);

  const staffCalendar = await getDeadlines(staffUsers[1], daysFromNow(-1), daysFromNow(7));
  assert.deepEqual(staffCalendar.body.items[0].keyWrap, taskBody.members[1].keyWrap);

  // Ngoài khoảng ngày thì không có.
  assert.equal((await getDeadlines(leaderUser, daysFromNow(3), daysFromNow(10))).body.items.length, 0);
});

test('Lịch hạn chót: khoảng ngày sai hoặc quá 62 ngày bị 400; Quản trị viên bị 403', { skip }, async () => {
  const leaderUser = await createLeader();
  assert.equal((await getDeadlines(leaderUser, daysFromNow(5), daysFromNow(1))).status, 400);
  assert.equal((await getDeadlines(leaderUser, daysFromNow(0), daysFromNow(70))).status, 400);
  const invalidDate = await request(app)
    .get('/api/v1/tasks/deadlines?from=khong-phai-ngay&to=2026-12-31T00:00:00Z')
    .set('Cookie', leaderUser.cookie);
  assert.equal(invalidDate.status, 400);

  const adminUser = await createTestUser({ role: 'ADMIN', clearance: null, hasPublicKey: false });
  assert.equal((await getStats(adminUser)).status, 403);
  assert.equal((await getDeadlines(adminUser, daysFromNow(0), daysFromNow(7))).status, 403);
});
