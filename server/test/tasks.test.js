// Kiểm thử API nhiệm vụ (gói M05). Chạy trên MySQL thật; MySQL chưa chạy thì các test bị bỏ qua.
// Tài khoản thử có tiền tố "m05x_" và bị xóa hết sau khi chạy xong.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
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
    // Xóa nhiệm vụ trước (task_members tự xóa theo, ON DELETE CASCADE), rồi mới xóa tài khoản:
    // xóa tài khoản trước thì khóa ngoại tasks.leader_id chặn lại.
    await query(
      'DELETE tasks FROM tasks JOIN users ON users.id = tasks.leader_id WHERE users.username LIKE ?',
      ['m05x\\_%'],
    );
    await query('DELETE FROM users WHERE username LIKE ?', ['m05x\\_%']);
  }
  provider.destroy();
  await pool.end();
});

// ---------- Tiện ích ----------

/**
 * Tạo tài khoản đã xong thiết lập (coi như đã đổi mật khẩu tạm và bật 2FA) rồi tạo sẵn phiên đăng
 * nhập, để test đi thẳng vào API nhiệm vụ mà không phải đăng nhập 2 bước mỗi lần.
 */
async function createTestUser({ role = 'STAFF', clearance = 1 } = {}) {
  const user = { id: randomUUID(), username: `m05x_${RUN_ID}${userCounter++}`, role };
  await query(
    "INSERT INTO users (id, username, display_name, password_hash, must_change_password, totp_enabled, role, clearance) VALUES (?, ?, 'Người thử nhiệm vụ', 'chua-dung-toi', FALSE, TRUE, ?, ?)",
    [user.id, user.username, role, clearance],
  );
  const session = await createSession(user.id);
  user.cookie = `tl_at=${session.access}`;
  return user;
}

/** Bản mã giả: GĐ này server chưa kiểm tra định dạng, chỉ lưu nguyên vẹn. */
const fakeCiphertext = label => ({ ct: Buffer.from(label).toString('base64'), iv: 'AAAAAAAAAAAAAAAA' });

function buildTaskBody({ staffUser }) {
  return {
    id: randomUUID(),
    classification: 1,
    encTitle: fakeCiphertext('tieu de'),
    encDescription: fakeCiphertext('mo ta'),
    deadline: new Date(Date.now() + 24 * 3600 * 1000).toISOString(), // hạn chót: 1 ngày sau
    submitterId: staffUser.id,
    leaderKeyWrap: fakeCiphertext('khoa cho lanh dao'),
    members: [{ userId: staffUser.id, keyWrap: fakeCiphertext('khoa cho nhan vien') }],
  };
}

const postTask = (user, body) => request(app).post('/api/v1/tasks').set('Cookie', user.cookie).send(body);
const getTask = (user, taskId) => request(app).get(`/api/v1/tasks/${taskId}`).set('Cookie', user.cookie);

// ---------- GĐ1: tạo và xem nhiệm vụ ----------

test('Lãnh đạo tạo nhiệm vụ: 201, trạng thái chờ blockchain xác nhận', { skip }, async () => {
  const leaderUser = await createTestUser({ role: 'LEADER', clearance: 3 });
  const staffUser = await createTestUser();
  const taskBody = buildTaskBody({ staffUser });

  const response = await postTask(leaderUser, taskBody);

  assert.equal(response.status, 201);
  assert.deepEqual(response.body, { id: taskBody.id, status: 'PENDING_CHAIN' });
});

test('Đọc lại nhiệm vụ vừa tạo: đủ bản mã và thành viên', { skip }, async () => {
  const leaderUser = await createTestUser({ role: 'LEADER', clearance: 3 });
  const staffUser = await createTestUser();
  const taskBody = buildTaskBody({ staffUser });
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

  const response = await postTask(staffUser, buildTaskBody({ staffUser }));

  assert.equal(response.status, 403);
});

test('Thiếu thành viên: 400, không ghi gì vào database', { skip }, async () => {
  const leaderUser = await createTestUser({ role: 'LEADER', clearance: 3 });
  const staffUser = await createTestUser();
  const taskBody = { ...buildTaskBody({ staffUser }), members: [] };

  const response = await postTask(leaderUser, taskBody);

  assert.equal(response.status, 400);
  const savedRows = await query('SELECT id FROM tasks WHERE id = ?', [taskBody.id]);
  assert.equal(savedRows.length, 0);
});

test('Nhiệm vụ không tồn tại: 404', { skip }, async () => {
  const leaderUser = await createTestUser({ role: 'LEADER', clearance: 3 });

  const response = await getTask(leaderUser, randomUUID());

  assert.equal(response.status, 404);
});

test('Chưa đăng nhập: 401', async () => {
  const response = await request(app).get(`/api/v1/tasks/${randomUUID()}`);

  assert.equal(response.status, 401);
});
