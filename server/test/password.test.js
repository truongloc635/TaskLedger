// Kiểm thử đổi mật khẩu (M02-R08) và bước thiết lập lần đầu đủ 3 bước (US-02, R07).
// Chạy trên MySQL thật. User thử tiền tố "m02p_".
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { authenticator } from 'otplib';
import { testApp as app } from './helpers.js';
import { pool, ping, query } from '../src/db/pool.js';
import { provider } from '../src/chain/provider.js';
import { hashPassword } from '../src/auth/password.js';
import { encryptSecret } from '../src/auth/totp.js';

const dbUp = await ping();
const skip = !dbUp && 'MySQL chưa chạy';
const TEMP = 'Mat-Khau-Tam@2026'; // mật khẩu tạm Quản trị viên cấp
const NEW = 'Mat-Khau-Moi#2026';
const tempHash = dbUp ? await hashPassword(TEMP) : null;
let seq = 0;

after(async () => {
  if (dbUp) await query('DELETE FROM users WHERE username LIKE ?', ['m02p\\_%']);
  provider.destroy();
  await pool.end();
});

// ---------- Tiện ích ----------

/** Mặc định: tài khoản mới tạo (còn mật khẩu tạm, chưa bật 2FA). totp: true → đã xong thiết lập. */
async function newUser({ totp = false } = {}) {
  const u = {
    id: randomUUID(),
    username: 'm02p_' + Date.now().toString(36) + seq++,
    secret: totp ? authenticator.generateSecret(20) : null,
  };
  await query(
    "INSERT INTO users (id, username, display_name, password_hash, must_change_password, totp_secret_enc, totp_enabled, role, clearance) VALUES (?, ?, 'Người thử mật khẩu', ?, ?, ?, ?, 'STAFF', 1)",
    [u.id, u.username, tempHash, !totp, totp ? encryptSecret(u.secret, u.id) : null, totp],
  );
  return u;
}
const api = path => '/api/v1' + path;
const cookiePair = (res, name) =>
  (res.headers['set-cookie'] || []).find(c => c.startsWith(name + '='))?.split(';')[0];
const sessionOf = res => `${cookiePair(res, 'tl_at')}; ${cookiePair(res, 'tl_rt')}`;

/** Đăng nhập đủ bước (kể cả 2FA nếu đã bật), trả chuỗi cookie phiên. */
async function login(u, password = TEMP) {
  const res = await request(app)
    .post(api('/auth/login'))
    .send({ username: u.username, password })
    .expect(200);
  if (res.body.next !== 'TOTP') return sessionOf(res);
  await query('UPDATE users SET totp_last_step = NULL WHERE id = ?', [u.id]); // cho phép dùng lại chu kỳ hiện tại
  const ok = await request(app)
    .post(api('/auth/2fa/verify'))
    .set('Cookie', cookiePair(res, 'tl_pre'))
    .send({ code: authenticator.generate(u.secret) })
    .expect(200);
  return sessionOf(ok);
}
const changePassword = (cookie, body) =>
  request(app).post(api('/auth/password')).set('Cookie', cookie).send(body);
const codeOf = async u => {
  await query('UPDATE users SET totp_last_step = NULL WHERE id = ?', [u.id]);
  return authenticator.generate(u.secret);
};

// ---------- Thiết lập lần đầu ----------

test(
  'lần đầu: đổi mật khẩu tạm không cần mã 2FA (chưa bật), xong thì mật khẩu cũ hết dùng được',
  { skip },
  async () => {
    const u = await newUser();
    const cookie = await login(u);
    const res = await changePassword(cookie, { oldPassword: TEMP, newPassword: NEW }).expect(200);
    assert.deepEqual(res.body.setup, { mustChangePassword: false, totpEnabled: false, done: false });

    const [row] = await query('SELECT must_change_password FROM users WHERE id = ?', [u.id]);
    assert.equal(row.must_change_password, 0);
    await request(app).post(api('/auth/login')).send({ username: u.username, password: TEMP }).expect(401);
    await request(app).post(api('/auth/login')).send({ username: u.username, password: NEW }).expect(200);

    const [log] = await query(
      "SELECT event FROM access_logs WHERE username = ? AND event = 'PASSWORD_CHANGED'",
      [u.username],
    );
    assert.ok(log, 'ghi nhật ký PASSWORD_CHANGED');
  },
);

test(
  'đủ 3 bước thiết lập (đổi mật khẩu, bật 2FA, tạo khóa) thì mới dùng được API nghiệp vụ',
  { skip },
  async () => {
    const u = await newUser();
    const cookie = await login(u);
    const keys = () => request(app).get(api('/me/keys')).set('Cookie', cookie);
    assert.equal((await keys().expect(403)).body.error.code, 'SETUP_REQUIRED');

    // Bước 1: đổi mật khẩu tạm
    await changePassword(cookie, { oldPassword: TEMP, newPassword: NEW }).expect(200);
    assert.equal((await keys().expect(403)).body.error.code, 'SETUP_REQUIRED', 'còn thiếu 2FA');

    // Bước 2: bật 2FA
    const setup = await request(app).post(api('/auth/2fa/setup')).set('Cookie', cookie).expect(200);
    const secret = new URL(setup.body.otpauthUrl).searchParams.get('secret');
    const enabled = await request(app)
      .post(api('/auth/2fa/enable'))
      .set('Cookie', cookie)
      .send({ code: authenticator.generate(secret) })
      .expect(200);
    assert.equal(enabled.body.setup.done, true);

    // Bước 3: qua được requireAuth, chưa có khóa thì 404
    assert.equal((await keys().expect(404)).body.error.code, 'KEYS_NOT_SET');
  },
);

// ---------- Chính sách mật khẩu ----------

test('mật khẩu mới yếu: 400 WEAK_PASSWORD kèm từng lỗi, mật khẩu không đổi', { skip }, async () => {
  const u = await newUser();
  const cookie = await login(u);
  const cases = [
    ['Ab1@', ['TOO_SHORT']],
    ['matkhaumoi@2026', ['NO_UPPER']],
    ['MATKHAUMOI@2026', ['NO_LOWER']],
    ['Matkhaumoi@abc', ['NO_DIGIT']],
    ['Matkhaumoi2026', ['NO_SPECIAL']],
    [`X@1${u.username.toUpperCase()}a`, ['CONTAINS_USERNAME']],
  ];
  for (const [newPassword, problems] of cases) {
    const res = await changePassword(cookie, { oldPassword: TEMP, newPassword }).expect(400);
    assert.equal(res.body.error.code, 'WEAK_PASSWORD');
    assert.deepEqual(res.body.error.problems, problems, newPassword);
  }
  await request(app).post(api('/auth/login')).send({ username: u.username, password: TEMP }).expect(200);
});

test('mật khẩu mới trùng mật khẩu cũ: 400 PASSWORD_UNCHANGED', { skip }, async () => {
  const u = await newUser();
  const res = await changePassword(await login(u), { oldPassword: TEMP, newPassword: TEMP }).expect(400);
  assert.equal(res.body.error.code, 'PASSWORD_UNCHANGED');
});

test('body thừa trường hoặc thiếu trường: 400; chưa đăng nhập: 401', { skip }, async () => {
  const cookie = await login(await newUser());
  await changePassword(cookie, { oldPassword: TEMP, newPassword: NEW, role: 'ADMIN' }).expect(400);
  await changePassword(cookie, { newPassword: NEW }).expect(400);
  await changePassword('', { oldPassword: TEMP, newPassword: NEW }).expect(401);
});

// ---------- Mật khẩu cũ và mã 2FA ----------

test(
  'đã bật 2FA: thiếu mã → TOTP_REQUIRED, sai mã → TOTP_INVALID, đúng mã → đổi được',
  { skip },
  async () => {
    const u = await newUser({ totp: true });
    const cookie = await login(u);
    const body = { oldPassword: TEMP, newPassword: NEW };
    assert.equal((await changePassword(cookie, body).expect(400)).body.error.code, 'TOTP_REQUIRED');
    const wrong = String((Number(await codeOf(u)) + 1) % 1_000_000).padStart(6, '0');
    assert.equal(
      (await changePassword(cookie, { ...body, code: wrong }).expect(400)).body.error.code,
      'TOTP_INVALID',
    );
    await changePassword(cookie, { ...body, code: await codeOf(u) }).expect(200);
  },
);

test(
  'sai mật khẩu cũ: 400 WRONG_PASSWORD (không phải 401), sai 5 lần thì khóa tài khoản',
  { skip },
  async () => {
    const u = await newUser({ totp: true });
    const cookie = await login(u);
    const body = { oldPassword: 'doan-bua', newPassword: NEW, code: '123456' };
    for (let i = 0; i < 4; i++) {
      const res = await changePassword(cookie, body).expect(400);
      assert.equal(res.body.error.code, 'WRONG_PASSWORD');
    }
    await changePassword(cookie, body).expect(423);
    // Lúc khóa, mật khẩu cũ đúng cũng bị từ chối
    await changePassword(cookie, { ...body, oldPassword: TEMP, code: await codeOf(u) }).expect(423);
    const fails = await query(
      "SELECT COUNT(*) AS n FROM access_logs WHERE username = ? AND event = 'LOGIN_FAIL' AND target = 'CHANGE_PASSWORD'",
      [u.username],
    );
    assert.equal(Number(fails[0].n), 5);
  },
);

// ---------- Phiên sau khi đổi ----------

test(
  'đổi mật khẩu xong: phiên trên thiết bị khác bị thu hồi, phiên đang dùng giữ nguyên',
  { skip },
  async () => {
    const u = await newUser({ totp: true });
    const laptop = await login(u);
    const phone = await login(u);
    await changePassword(laptop, { oldPassword: TEMP, newPassword: NEW, code: await codeOf(u) }).expect(200);

    await request(app).get(api('/auth/me')).set('Cookie', phone).expect(401);
    await request(app).post(api('/auth/refresh')).set('Cookie', phone).expect(401);
    await request(app).get(api('/auth/me')).set('Cookie', laptop).expect(200);
    await request(app).post(api('/auth/refresh')).set('Cookie', laptop).expect(200);
  },
);
