// Kiểm thử API quản trị (M02-R11..R14). Chạy trên MySQL thật. User thử tiền tố "m02x_".
import { test, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { passwordProblems } from '@taskledger/shared';
import { testApp as app } from './helpers.js';
import { pool, ping, query } from '../src/db/pool.js';
import { provider } from '../src/chain/provider.js';
import { hashPassword } from '../src/auth/password.js';
import { createSession } from '../src/auth/session.js';
import { logAccess } from '../src/auth/index.js';
import { integrations } from '../src/integrations/index.js';

const dbUp = await ping();
const skip = !dbUp && 'MySQL chưa chạy';
const PASSWORD = 'Quan-Tri-Thu@2026';
const passwordHash = dbUp ? await hashPassword(PASSWORD) : null;
const RUN = Date.now().toString(36);
let seq = 0;

// Thay hàm giả của các gói khác bằng bản ghi lại lời gọi; trả lại bản gốc sau mỗi test
const realIntegrations = { ...integrations };
const calls = { findOpenTasksAbove: [], syncMember: [], disconnectUser: [] };
function spyIntegrations({ openTasks = [] } = {}) {
  for (const k of Object.keys(calls)) calls[k] = [];
  integrations.findOpenTasksAbove = async (...a) => (calls.findOpenTasksAbove.push(a), openTasks);
  integrations.syncMember = async (...a) => void calls.syncMember.push(a);
  integrations.disconnectUser = async (...a) => void calls.disconnectUser.push(a);
}
afterEach(() => Object.assign(integrations, realIntegrations));

after(async () => {
  if (dbUp) await query('DELETE FROM users WHERE username LIKE ?', ['m02x\\_%']);
  provider.destroy();
  await pool.end();
});

// ---------- Tiện ích ----------

const name = () => `m02x_${RUN}${seq++}`;

/** Tài khoản đã xong thiết lập, đăng nhập 1 bước được (không bật 2FA thật: chỉ đánh dấu). */
async function newUser({ role = 'STAFF', clearance = 1, setupDone = true } = {}) {
  const u = { id: randomUUID(), username: name(), role };
  await query(
    "INSERT INTO users (id, username, display_name, password_hash, must_change_password, totp_enabled, role, clearance) VALUES (?, ?, 'Người thử quản trị', ?, ?, ?, ?, ?)",
    [u.id, u.username, passwordHash, !setupDone, setupDone, role, role === 'ADMIN' ? null : clearance],
  );
  u.cookie = `tl_at=${(await createSession(u.id)).access}`;
  return u;
}
const admin = dbUp ? await newUser({ role: 'ADMIN' }) : null;
const as = (u = admin) => ({
  get: path =>
    request(app)
      .get('/api/v1/admin' + path)
      .set('Cookie', u.cookie),
  post: (path, body) =>
    request(app)
      .post('/api/v1/admin' + path)
      .set('Cookie', u.cookie)
      .send(body),
  patch: (path, body) =>
    request(app)
      .patch('/api/v1/admin' + path)
      .set('Cookie', u.cookie)
      .send(body),
});
const login = (username, password) => request(app).post('/api/v1/auth/login').send({ username, password });
const row = async id => (await query('SELECT * FROM users WHERE id = ?', [id]))[0];
const lastLog = async (username, event) =>
  (
    await query('SELECT target FROM access_logs WHERE username = ? AND event = ? ORDER BY id DESC LIMIT 1', [
      username,
      event,
    ])
  )[0];

// ---------- Phân quyền ----------

test('chỉ Quản trị viên đã xong thiết lập mới gọi được', { skip }, async () => {
  for (const role of ['LEADER', 'STAFF']) {
    const res = await as(await newUser({ role }))
      .get('/users')
      .expect(403);
    assert.equal(res.body.error.code, 'FORBIDDEN');
  }
  const fresh = await newUser({ role: 'ADMIN', setupDone: false });
  assert.equal((await as(fresh).get('/users').expect(403)).body.error.code, 'SETUP_REQUIRED');
  await request(app).get('/api/v1/admin/users').expect(401);
  await request(app).get('/api/v1/admin/access-logs').expect(401);
});

// ---------- Tạo tài khoản ----------

test(
  'tạo tài khoản: trả mật khẩu tạm một lần, đủ chính sách, lần đầu đăng nhập phải thiết lập',
  { skip },
  async () => {
    const username = name();
    const res = await as()
      .post('/users', { username, displayName: 'Trần Văn Mới', role: 'STAFF', clearance: 2 })
      .expect(201);
    const { user, temporaryPassword } = res.body;
    assert.equal(user.username, username);
    assert.equal(user.clearance, 2);
    assert.equal(user.mustChangePassword, true);
    assert.equal(user.totpEnabled, false);
    assert.deepEqual(passwordProblems(temporaryPassword, username), []);
    assert.ok(!JSON.stringify(user).match(/password_hash|\$argon2|totp_secret/));

    const first = await login(username, temporaryPassword).expect(200);
    assert.equal(first.body.next, 'SETUP');
    assert.equal(first.body.setup.mustChangePassword, true);

    // Mật khẩu tạm không lưu ở đâu khác: danh sách, chi tiết, nhật ký đều không có
    const list = await as()
      .get('/users?q=' + username)
      .expect(200);
    assert.ok(!JSON.stringify(list.body).includes(temporaryPassword));
    const log = await lastLog(admin.username, 'ADMIN_USER_CHANGED');
    assert.equal(log.target, `${user.id}:CREATE`);
  },
);

test(
  'tạo tài khoản: trùng tên 409; vai trò và cấp mật không khớp, tên sai định dạng 400',
  { skip },
  async () => {
    const username = name();
    const body = { username, displayName: 'A', role: 'LEADER', clearance: 3 };
    await as().post('/users', body).expect(201);
    assert.equal((await as().post('/users', body).expect(409)).body.error.code, 'USERNAME_TAKEN');
    const bad = [
      { ...body, username: name(), role: 'ADMIN', clearance: 1 }, // Quản trị viên không có cấp mật
      { ...body, username: name(), clearance: undefined }, // Lãnh đạo phải có cấp mật
      { ...body, username: name(), clearance: 4 },
      { ...body, username: 'AB' },
      { ...body, username: "x'; DROP TABLE users; --" },
      { ...body, username: name(), role: 'ROOT' },
      { ...body, username: name(), password: 'tu-dat' }, // trường lạ
    ];
    for (const b of bad) await as().post('/users', b).expect(400);
    await as().post('/users', { username: name(), displayName: 'QTV', role: 'ADMIN' }).expect(201);
  },
);

// ---------- Danh sách ----------

test(
  'danh sách: lọc theo tên, vai trò, trạng thái; LIKE không hiểu % là ký tự đại diện',
  { skip },
  async () => {
    const leader = await newUser({ role: 'LEADER', clearance: 2 });
    const staff = await newUser();
    await query("UPDATE users SET status = 'DISABLED' WHERE id = ?", [staff.id]);

    const all = await as().get(`/users?q=m02x_${RUN}`).expect(200);
    assert.equal(all.body.pageSize, 50);
    assert.ok(all.body.items.some(u => u.id === leader.id) && all.body.items.some(u => u.id === staff.id));

    const leaders = await as().get(`/users?q=m02x_${RUN}&role=LEADER`).expect(200);
    assert.ok(leaders.body.items.every(u => u.role === 'LEADER'));
    assert.ok(leaders.body.items.some(u => u.id === leader.id));

    const disabled = await as().get(`/users?q=m02x_${RUN}&status=DISABLED`).expect(200);
    assert.deepEqual(
      disabled.body.items.map(u => u.id),
      [staff.id],
    );

    assert.equal((await as().get('/users?q=%25').expect(200)).body.total, 0, 'tìm đúng ký tự %');
    await as().get('/users?role=ROOT').expect(400);
    await as().get('/users?page=0').expect(400);
    await as().get('/users?sort=password_hash').expect(400);
  },
);

// ---------- Tiêu chí nghiệm thu 1: Quản trị viên mở khóa ----------

test('mở khóa tài khoản bị khóa tạm sau 5 lần sai: đăng nhập lại được ngay', { skip }, async () => {
  const u = await newUser();
  for (let i = 0; i < 4; i++) await login(u.username, 'sai').expect(401);
  await login(u.username, 'sai').expect(423);
  await login(u.username, PASSWORD).expect(423);

  const res = await as().post(`/users/${u.id}/unlock`).expect(200);
  assert.equal(res.body.user.lockedUntil, null);
  assert.equal(res.body.user.lockCount, 0);
  await login(u.username, PASSWORD).expect(200);
  assert.equal((await lastLog(admin.username, 'ADMIN_UNLOCK')).target, u.id);
});

test('mở khóa tài khoản bị khóa hẳn (lần khóa thứ 3): trở lại ACTIVE', { skip }, async () => {
  const u = await newUser();
  await query('UPDATE users SET lock_count = 2 WHERE id = ?', [u.id]);
  for (let i = 0; i < 5; i++) await login(u.username, 'sai');
  assert.equal((await row(u.id)).status, 'LOCKED');
  await login(u.username, PASSWORD).expect(423);

  const res = await as().post(`/users/${u.id}/unlock`).expect(200);
  assert.equal(res.body.user.status, 'ACTIVE');
  await login(u.username, PASSWORD).expect(200);
});

test('mở khóa không kích hoạt lại tài khoản đã bị vô hiệu hóa', { skip }, async () => {
  const u = await newUser();
  await query("UPDATE users SET status = 'DISABLED' WHERE id = ?", [u.id]);
  assert.equal((await as().post(`/users/${u.id}/unlock`).expect(200)).body.user.status, 'DISABLED');
});

// ---------- Đặt lại mật khẩu ----------

test(
  'đặt lại mật khẩu: mật khẩu tạm mới, thu hồi mọi phiên, giữ nguyên 2FA và khóa mã hóa',
  { skip },
  async () => {
    const u = await newUser();
    const keys = { kty: 'EC', crv: 'P-256', x: 'a', y: 'b' };
    await query('UPDATE users SET public_key = ?, totp_secret_enc = ? WHERE id = ?', [
      JSON.stringify(keys),
      'v1.giu.nguyen.2fa',
      u.id,
    ]);
    const res = await as().post(`/users/${u.id}/reset-password`).expect(200);
    const { temporaryPassword } = res.body;
    assert.deepEqual(passwordProblems(temporaryPassword, u.username), []);

    await request(app).get('/api/v1/auth/me').set('Cookie', u.cookie).expect(401);
    await login(u.username, PASSWORD).expect(401);
    const after = await row(u.id);
    assert.equal(after.must_change_password, 1);
    assert.equal(after.totp_enabled, 1);
    assert.equal(after.totp_secret_enc, 'v1.giu.nguyen.2fa');
    assert.deepEqual(after.public_key, keys);
    assert.equal((await lastLog(admin.username, 'ADMIN_USER_CHANGED')).target, `${u.id}:RESET_PASSWORD`);
  },
);

// ---------- Sửa vai trò, cấp mật, trạng thái ----------

test('hạ cấp mật khi còn nhiệm vụ mật cao hơn: 409 kèm danh sách, không đổi gì (R12)', { skip }, async () => {
  const u = await newUser({ clearance: 3 });
  const tasks = [{ id: randomUUID(), classification: 3, status: 'IN_PROGRESS' }];
  spyIntegrations({ openTasks: tasks });
  const res = await as().patch(`/users/${u.id}`, { clearance: 1 }).expect(409);
  assert.equal(res.body.error.code, 'OPEN_TASKS_ABOVE_CLEARANCE');
  assert.deepEqual(res.body.error.tasks, tasks);
  assert.deepEqual(calls.findOpenTasksAbove, [[u.id, 1]]);
  assert.equal((await row(u.id)).clearance, 3);
  assert.equal(calls.syncMember.length, 0);
});

test(
  'hạ cấp mật khi không còn nhiệm vụ: đổi được, gọi syncMember; nâng cấp mật thì không cần kiểm',
  { skip },
  async () => {
    const u = await newUser({ clearance: 3 });
    spyIntegrations();
    assert.equal((await as().patch(`/users/${u.id}`, { clearance: 2 }).expect(200)).body.user.clearance, 2);
    assert.deepEqual(calls.syncMember, [[u.id]]);
    assert.equal((await lastLog(admin.username, 'ADMIN_USER_CHANGED')).target, `${u.id}:CLEARANCE`);

    spyIntegrations();
    await as().patch(`/users/${u.id}`, { clearance: 3 }).expect(200);
    assert.equal(calls.findOpenTasksAbove.length, 0);
  },
);

test(
  'vô hiệu hóa: phiên chết ngay, đóng kết nối chat, đồng bộ contract, không đăng nhập được (R13)',
  { skip },
  async () => {
    const u = await newUser();
    await request(app).get('/api/v1/auth/me').set('Cookie', u.cookie).expect(200);
    spyIntegrations();
    const res = await as().patch(`/users/${u.id}`, { status: 'DISABLED' }).expect(200);
    assert.equal(res.body.user.status, 'DISABLED');
    assert.deepEqual(calls.disconnectUser, [[u.id]]);
    assert.deepEqual(calls.syncMember, [[u.id]]);
    await request(app).get('/api/v1/auth/me').set('Cookie', u.cookie).expect(401);
    const [{ alive }] = await query(
      'SELECT COUNT(*) AS alive FROM refresh_tokens WHERE user_id = ? AND revoked_at IS NULL',
      [u.id],
    );
    assert.equal(Number(alive), 0);
    await login(u.username, PASSWORD).expect(401);

    // Kích hoạt lại thì đăng nhập được
    await as().patch(`/users/${u.id}`, { status: 'ACTIVE' }).expect(200);
    await login(u.username, PASSWORD).expect(200);
  },
);

test('đổi vai trò: sang ADMIN thì bỏ cấp mật; từ ADMIN sang STAFF phải có cấp mật', { skip }, async () => {
  const u = await newUser({ role: 'LEADER', clearance: 2 });
  spyIntegrations();
  const toAdmin = await as().patch(`/users/${u.id}`, { role: 'ADMIN' }).expect(200);
  assert.equal(toAdmin.body.user.clearance, null);
  assert.deepEqual(calls.disconnectUser, [[u.id]]); // kết nối chat cũ mang vai trò cũ: phải đóng
  assert.deepEqual(calls.findOpenTasksAbove, [[u.id, 0]], 'Quản trị viên không tham gia nhiệm vụ nào');

  await as().patch(`/users/${u.id}`, { role: 'STAFF' }).expect(400);
  await as().patch(`/users/${u.id}`, { role: 'STAFF', clearance: null }).expect(400);
  await as().patch(`/users/${u.id}`, { role: 'ADMIN', clearance: 1 }).expect(400);
  const back = await as().patch(`/users/${u.id}`, { role: 'STAFF', clearance: 1 }).expect(200);
  assert.equal(back.body.user.role, 'STAFF');
});

test('không tự hạ quyền hay tự vô hiệu hóa; LOCKED phải gỡ bằng /unlock', { skip }, async () => {
  assert.equal(
    (await as().patch(`/users/${admin.id}`, { status: 'DISABLED' }).expect(409)).body.error.code,
    'CANNOT_CHANGE_SELF',
  );
  await as().patch(`/users/${admin.id}`, { role: 'STAFF', clearance: 1 }).expect(409);

  const u = await newUser();
  await query("UPDATE users SET status = 'LOCKED' WHERE id = ?", [u.id]);
  assert.equal(
    (await as().patch(`/users/${u.id}`, { status: 'ACTIVE' }).expect(409)).body.error.code,
    'USE_UNLOCK',
  );
  await as().patch(`/users/${u.id}`, { status: 'LOCKED' }).expect(400);
});

test('id sai định dạng hoặc không tồn tại: 404; body rỗng hoặc trường lạ: 400', { skip }, async () => {
  for (const id of ['abc', "1' OR '1'='1", randomUUID()]) {
    await as()
      .post(`/users/${encodeURIComponent(id)}/unlock`)
      .expect(404);
    await as()
      .post(`/users/${encodeURIComponent(id)}/reset-password`)
      .expect(404);
  }
  const u = await newUser();
  await as().patch(`/users/${u.id}`, {}).expect(400);
  await as().patch(`/users/${u.id}`, { password_hash: 'x' }).expect(400);
});

// ---------- Nhật ký truy cập ----------

test('nhật ký: lọc theo người, sự kiện, thời gian; 50 dòng mỗi trang, mới nhất trước', { skip }, async () => {
  const u = await newUser();
  const req = { ip: '10.0.0.9', get: () => 'test' };
  for (let i = 0; i < 55; i++) {
    await logAccess('TASK_OPENED', { userId: u.id, username: u.username, targetId: `task-${i}` }, req);
  }
  await logAccess('LOGOUT', { userId: u.id, username: u.username }, req);

  const p1 = await as().get(`/access-logs?userId=${u.id}&event=TASK_OPENED`).expect(200);
  assert.equal(p1.body.total, 55);
  assert.equal(p1.body.items.length, 50);
  assert.equal(p1.body.items[0].target, 'task-54', 'mới nhất trước');
  const p2 = await as().get(`/access-logs?userId=${u.id}&event=TASK_OPENED&page=2`).expect(200);
  assert.equal(p2.body.items.length, 5);
  assert.equal(p2.body.items.at(-1).target, 'task-0');

  assert.equal((await as().get(`/access-logs?userId=${u.id}`).expect(200)).body.total, 56);
  const future = new Date(Date.now() + 60_000).toISOString();
  assert.equal((await as().get(`/access-logs?userId=${u.id}&from=${future}`).expect(200)).body.total, 0);
  const past = new Date(Date.now() - 60_000).toISOString();
  assert.equal((await as().get(`/access-logs?userId=${u.id}&from=${past}&to=${future}`)).body.total, 56);
});

test('nhật ký: tham số sai trả 400', { skip }, async () => {
  const now = new Date().toISOString();
  for (const qs of ['event=HACKED', 'userId=abc', 'from=ngay-mai', `from=${now}&to=${now}`, 'limit=1000']) {
    await as()
      .get('/access-logs?' + qs)
      .expect(400);
  }
});

test('bỏ cấp mật (clearance null) của Nhân viên: 400, không lặng lẽ bỏ qua', { skip }, async () => {
  const u = await newUser({ clearance: 2 });
  await as().patch(`/users/${u.id}`, { clearance: null }).expect(400);
  assert.equal((await row(u.id)).clearance, 2);
});
