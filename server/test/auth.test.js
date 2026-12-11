// Kiểm thử gói M02: đăng nhập, requireAuth, requireRole. Chạy trên MySQL thật, tự bỏ qua khi
// MySQL chưa chạy. Mỗi lần chạy tạo user thử tiền tố "m02t_" và xóa ở cuối.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import jwt from 'jsonwebtoken';
// App bọc sẵn token CSRF và IP riêng cho mỗi request (xem helpers.js)
import { testApp as app } from './helpers.js';
import { pool, ping, query } from '../src/db/pool.js';
import { provider } from '../src/chain/provider.js';
import { hashPassword } from '../src/auth/password.js';
import { requireAuth, requireRole } from '../src/auth/index.js';
import { errorHandler } from '../src/auth/errors.js';
import { createSession } from '../src/auth/session.js';
// Phiên thật trong DB (GĐ5: access token phải gắn với một phiên còn sống)
const accessFor = async id => (await createSession(id)).access;
import { LOGIN_FAIL_MIN_MS } from '../src/auth/timing.js';

const dbUp = await ping();
const skip = !dbUp && 'MySQL chưa chạy';
const PASSWORD = 'Thu-Dang-Nhap@2026';
const suffix = Date.now().toString(36);
const staff = { id: randomUUID(), username: 'm02t_s' + suffix, role: 'STAFF' };
const leader = { id: randomUUID(), username: 'm02t_l' + suffix, role: 'LEADER' };

async function createUser(u, status = 'ACTIVE') {
  await query(
    "INSERT INTO users (id, username, display_name, password_hash, role, clearance, status) VALUES (?, ?, 'Người thử', ?, ?, 2, ?)",
    [u.id, u.username, await hashPassword(PASSWORD), u.role, status],
  );
}

before(async () => {
  if (!dbUp) return;
  await createUser(staff);
  await createUser(leader);
});
after(async () => {
  if (dbUp) await query('DELETE FROM users WHERE username LIKE ?', ['m02t\\_%']);
  provider.destroy();
  await pool.end();
});

const login = body => request(app).post('/api/v1/auth/login').send(body);
// supertest chạy HTTP nên không tự gửi lại cookie Secure: lấy cookie từ response rồi gắn tay.
const accessCookie = res => (res.headers['set-cookie'] || []).find(c => c.startsWith('tl_at='));
const loginCookie = async u => accessCookie(await login({ username: u.username, password: PASSWORD }));

// ---------- Đăng nhập ----------

test('đăng nhập đúng: trả thông tin user và đặt cookie tl_at an toàn', { skip }, async () => {
  const res = await login({ username: staff.username, password: PASSWORD }).expect(200);
  assert.deepEqual(res.body.user, {
    id: staff.id,
    username: staff.username,
    displayName: 'Người thử',
    role: 'STAFF',
    clearance: 2,
    wallet: null,
    hasKeys: false,
  });
  // Chưa bật 2FA, còn mật khẩu tạm: phải đi tiếp tới bước thiết lập (GĐ4)
  assert.equal(res.body.next, 'SETUP');
  assert.deepEqual(res.body.setup, { mustChangePassword: true, totpEnabled: false, done: false });
  const cookie = accessCookie(res);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /Secure/);
  assert.match(cookie, /SameSite=Strict/);
  // Không lộ hash mật khẩu hay bí mật 2FA (tên trường setup.mustChangePassword, totpEnabled thì được)
  assert.doesNotMatch(JSON.stringify(res.body), /\$argon2|password_hash|totp_secret|totp_last_step/i);
});

test('sai mật khẩu và sai username trả cùng một thông báo, không đặt cookie', { skip }, async () => {
  const wrongPass = await login({ username: staff.username, password: 'sai-mat-khau' }).expect(401);
  const wrongUser = await login({ username: 'khong_ton_tai_xyz', password: PASSWORD }).expect(401);
  assert.deepEqual(wrongPass.body, wrongUser.body);
  assert.equal(wrongPass.body.error.message, 'Sai thông tin đăng nhập.');
  assert.equal(accessCookie(wrongPass), undefined);
});

test('body sai: thiếu trường, sai kiểu, trường lạ, JSON hỏng, quá dài đều trả 400', { skip }, async () => {
  const bad = [
    {},
    { username: staff.username },
    { username: ['a'], password: { $ne: 1 } },
    { username: staff.username, password: PASSWORD, role: 'ADMIN' }, // trường lạ (.strict)
    { username: staff.username, password: 'x'.repeat(257) },
  ];
  for (const body of bad) {
    const res = await login(body).expect(400);
    assert.equal(res.body.error.code, 'VALIDATION');
  }
  const broken = await request(app)
    .post('/api/v1/auth/login')
    .set('Content-Type', 'application/json')
    .send('{"username":')
    .expect(400);
  assert.equal(broken.body.error.code, 'BAD_JSON');
});

test('tài khoản không ACTIVE không đăng nhập được, thông báo như sai mật khẩu', { skip }, async () => {
  const disabled = { id: randomUUID(), username: 'm02t_d' + suffix, role: 'STAFF' };
  await createUser(disabled, 'DISABLED');
  const res = await login({ username: disabled.username, password: PASSWORD }).expect(401);
  assert.equal(res.body.error.code, 'BAD_CREDENTIALS');
});

// Tiêu chí nghiệm thu 2 của M02
test(
  'chênh thời gian: username không tồn tại và sai mật khẩu chênh dưới 50 ms (TB 20 lần)',
  { skip },
  async () => {
    // User riêng cho phép đo: sai liên tục sẽ bị khóa (GĐ3), khi đó server trả 423 ngay mà không
    // chạy argon2 và phép đo mất ý nghĩa. Đưa bộ đếm về 0 trước mỗi lần đo để luôn đo đúng nhánh
    // "sai mật khẩu" (gồm cả chi phí ghi bộ đếm).
    const target = { id: randomUUID(), username: 'm02t_t' + suffix, role: 'STAFF' };
    await createUser(target);
    const resetCounters = () =>
      query('UPDATE users SET failed_login_count = 0, lock_count = 0, lock_until = NULL WHERE id = ?', [
        target.id,
      ]);
    const time = async (body, expectedStatus) => {
      const t = performance.now();
      const res = await login(body);
      const ms = performance.now() - t;
      assert.equal(res.status, expectedStatus, 'phải đo đúng nhánh sai mật khẩu, không phải nhánh bị khóa');
      return ms;
    };
    await time({ username: target.username, password: 'khoi-dong' }, 401); // làm nóng
    let existing = 0;
    let missing = 0;
    for (let i = 0; i < 20; i++) {
      await resetCounters();
      // Xen kẽ hai loại để nhiễu của máy chia đều cho cả hai
      existing += await time({ username: target.username, password: 'sai-mat-khau-' + i }, 401);
      missing += await time({ username: 'm02t_khong_co_' + i, password: 'sai-mat-khau-' + i }, 401);
    }
    // Cả hai nhánh đều phải chờ tới thời gian tối thiểu (GĐ3, auth/timing.js)
    assert.ok(existing / 20 >= LOGIN_FAIL_MIN_MS - 5, `nhánh có thật chỉ ${existing / 20} ms`);
    assert.ok(missing / 20 >= LOGIN_FAIL_MIN_MS - 5, `nhánh không tồn tại chỉ ${missing / 20} ms`);
    const diff = Math.abs(existing - missing) / 20;
    assert.ok(
      diff < 50,
      `chênh ${diff.toFixed(1)} ms (có thật ${existing / 20} ms, không có ${missing / 20} ms)`,
    );
  },
);

// ---------- /me, logout ----------

test('GET /auth/me có cookie trả đúng người, không có cookie trả 401', { skip }, async () => {
  const me = await request(app)
    .get('/api/v1/auth/me')
    .set('Cookie', await loginCookie(staff))
    .expect(200);
  assert.equal(me.body.user.username, staff.username);
  const anon = await request(app).get('/api/v1/auth/me').expect(401);
  assert.equal(anon.body.error.code, 'UNAUTHENTICATED');
});

test('từ chối token giả, ký bằng khóa khác, alg none hoặc sai loại', { skip }, async () => {
  const forged = jwt.sign({ sub: staff.id, typ: 'access' }, 'khoa-cua-ke-tan-cong');
  const none = jwt.sign({ sub: staff.id, typ: 'access' }, null, { algorithm: 'none' });
  const { jwtSecret } = (await import('../src/config.js')).config;
  const wrongType = jwt.sign({ sub: staff.id, typ: 'pre2fa' }, jwtSecret, { algorithm: 'HS256' });
  for (const t of [forged, none, wrongType, 'rac']) {
    await request(app).get('/api/v1/auth/me').set('Cookie', `tl_at=${t}`).expect(401);
  }
});

test('vô hiệu hóa tài khoản có tác dụng ngay với phiên đang mở', { skip }, async () => {
  const u = { id: randomUUID(), username: 'm02t_v' + suffix, role: 'STAFF' };
  await createUser(u);
  const cookie = await loginCookie(u);
  await request(app).get('/api/v1/auth/me').set('Cookie', cookie).expect(200);
  await query("UPDATE users SET status = 'DISABLED' WHERE id = ?", [u.id]);
  await request(app).get('/api/v1/auth/me').set('Cookie', cookie).expect(401);
});

test('POST /auth/logout xóa cookie tl_at', { skip }, async () => {
  const res = await request(app).post('/api/v1/auth/logout').expect(204);
  const cleared = accessCookie(res);
  assert.match(cleared, /^tl_at=;/);
  assert.match(cleared, /Expires=Thu, 01 Jan 1970/);
});

// ---------- requireAuth, requireRole dùng cho các gói khác ----------

// App nhỏ mô phỏng cách gói khác (M05...) gắn middleware
const demo = express()
  .use(cookieParser())
  .get('/leader-only', requireAuth, requireRole('LEADER', 'ADMIN'), (req, res) => res.json(req.user))
  .use(errorHandler);

test('requireAuth chặn tài khoản chưa thiết lập xong: 403 SETUP_REQUIRED (R07)', { skip }, async () => {
  // Người dùng thử mới tạo: must_change_password = TRUE (mặc định), chưa bật 2FA
  const res = await request(demo)
    .get('/leader-only')
    .set('Cookie', `tl_at=${await accessFor(leader.id)}`)
    .expect(403);
  assert.equal(res.body.error.code, 'SETUP_REQUIRED');
});

test('requireRole: đúng vai trò thì qua và có req.user, sai vai trò trả 403', { skip }, async () => {
  // Đánh dấu đã thiết lập xong (bước thiết lập thật có test riêng trong totp.test.js)
  await query('UPDATE users SET must_change_password = FALSE, totp_enabled = TRUE WHERE id IN (?, ?)', [
    leader.id,
    staff.id,
  ]);
  const ok = await request(demo)
    .get('/leader-only')
    .set('Cookie', `tl_at=${await accessFor(leader.id)}`)
    .expect(200);
  assert.deepEqual(ok.body, {
    id: leader.id,
    username: leader.username,
    role: 'LEADER',
    clearance: 2,
    wallet: null,
    setupDone: true,
  });

  const denied = await request(demo)
    .get('/leader-only')
    .set('Cookie', `tl_at=${await accessFor(staff.id)}`)
    .expect(403);
  assert.equal(denied.body.error.code, 'FORBIDDEN');
  await request(demo).get('/leader-only').expect(401);
});
