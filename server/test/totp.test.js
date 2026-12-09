// Kiểm thử 2FA TOTP và bắt buộc thiết lập (M02-R04, R07). Chạy trên MySQL thật.
// User thử tiền tố "m02f_" (node --test chạy các file song song, mỗi file một tiền tố riêng).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { authenticator } from 'otplib';
// App bọc sẵn token CSRF và IP riêng cho mỗi request (xem helpers.js)
import { testApp as app } from './helpers.js';
import { pool, ping, query } from '../src/db/pool.js';
import { provider } from '../src/chain/provider.js';
import { hashPassword } from '../src/auth/password.js';
import { encryptSecret, decryptSecret, verifyAndConsume } from '../src/auth/totp.js';
import { requireAuth } from '../src/auth/index.js';
import { errorHandler } from '../src/auth/errors.js';

const dbUp = await ping();
const skip = !dbUp && 'MySQL chưa chạy';
const PASSWORD = 'Thu-Hai-Buoc@2026';
let seq = 0;

after(async () => {
  if (dbUp) await query('DELETE FROM users WHERE username LIKE ?', ['m02f\\_%']);
  provider.destroy();
  await pool.end();
});

// ---------- Tiện ích ----------

async function newUser({ mustChange = false } = {}) {
  const u = { id: randomUUID(), username: 'm02f_' + Date.now().toString(36) + seq++ };
  await query(
    "INSERT INTO users (id, username, display_name, password_hash, must_change_password, role, clearance) VALUES (?, ?, 'Người thử 2FA', ?, ?, 'STAFF', 1)",
    [u.id, u.username, await hashPassword(PASSWORD), mustChange],
  );
  return u;
}
const cookieOf = (res, name) => (res.headers['set-cookie'] || []).find(c => c.startsWith(name + '='));
const pair = c => c.split(';')[0]; // "tl_at=..." để gắn vào header Cookie
const api = path => '/api/v1/auth' + path;
const login = u => request(app).post(api('/login')).send({ username: u.username, password: PASSWORD });
// Mã TOTP tại thời điểm lệch offsetSec giây so với bây giờ
const codeAt = (secret, offsetSec = 0) =>
  authenticator.clone({ epoch: Date.now() + offsetSec * 1000 }).generate(secret);
const wrongCode = secret => String((Number(codeAt(secret)) + 500_000) % 1_000_000).padStart(6, '0');
// Cho phép dùng lại chu kỳ hiện tại (test chạy nhanh hơn 30 giây một chu kỳ)
const resetStep = u => query('UPDATE users SET totp_last_step = NULL WHERE id = ?', [u.id]);

/** Đăng nhập lần đầu rồi bật 2FA qua API như người dùng thật. Trả bí mật và cookie phiên. */
async function enrol(u) {
  const access = pair(cookieOf(await login(u).expect(200), 'tl_at'));
  const setup = await request(app).post(api('/2fa/setup')).set('Cookie', access).expect(200);
  const secret = new URL(setup.body.otpauthUrl).searchParams.get('secret');
  await request(app)
    .post(api('/2fa/enable'))
    .set('Cookie', access)
    .send({ code: codeAt(secret) })
    .expect(200);
  await resetStep(u);
  return { secret, access };
}

/** Bước 1 (mật khẩu) cho tài khoản đã bật 2FA: trả cookie tạm tl_pre. */
async function preCookie(u) {
  const res = await login(u).expect(200);
  assert.equal(res.body.next, 'TOTP');
  return pair(cookieOf(res, 'tl_pre'));
}
const verify = (pre, code) => request(app).post(api('/2fa/verify')).set('Cookie', pre).send({ code });

// ---------- Mã hóa bí mật ----------

test('bí mật TOTP mã hóa AES-GCM, gắn với đúng người dùng', () => {
  const secret = authenticator.generateSecret(20);
  const id = randomUUID();
  const enc = encryptSecret(secret, id);
  assert.ok(!enc.includes(secret), 'bản mã không được chứa bí mật gốc');
  assert.notEqual(encryptSecret(secret, id), enc, 'IV ngẫu nhiên: mỗi lần mã hóa ra bản mã khác');
  assert.equal(decryptSecret(enc, id), secret);
  assert.throws(() => decryptSecret(enc, randomUUID()), 'chép sang người khác thì không giải mã được');
  const parts = enc.split('.');
  parts[3] = Buffer.from('sua-ban-ma').toString('base64');
  assert.throws(() => decryptSecret(parts.join('.'), id), 'sửa bản mã thì không giải mã được');
});

// ---------- Thiết lập lần đầu ----------

test(
  'lần đầu đăng nhập: next SETUP, API nghiệp vụ trả 403 SETUP_REQUIRED, /me vẫn dùng được',
  { skip },
  async () => {
    const u = await newUser();
    const res = await login(u).expect(200);
    assert.equal(res.body.next, 'SETUP');
    assert.equal(cookieOf(res, 'tl_pre'), undefined);
    const access = pair(cookieOf(res, 'tl_at'));

    const demo = express()
      .use(cookieParser())
      .get('/nghiep-vu', requireAuth, (_req, r) => r.json({ ok: true }))
      .use(errorHandler);
    const blocked = await request(demo).get('/nghiep-vu').set('Cookie', access).expect(403);
    assert.equal(blocked.body.error.code, 'SETUP_REQUIRED');

    const me = await request(app).get(api('/me')).set('Cookie', access).expect(200);
    assert.deepEqual(me.body.setup, { mustChangePassword: false, totpEnabled: false, done: false });

    // Bật 2FA xong thì qua được
    const setup = await request(app).post(api('/2fa/setup')).set('Cookie', access).expect(200);
    const secret = new URL(setup.body.otpauthUrl).searchParams.get('secret');
    await request(app)
      .post(api('/2fa/enable'))
      .set('Cookie', access)
      .send({ code: codeAt(secret) })
      .expect(200);
    await request(demo).get('/nghiep-vu').set('Cookie', access).expect(200);
  },
);

test('2fa/setup trả QR, lưu bí mật đã mã hóa, chưa bật 2FA cho tới khi nhập đúng mã', { skip }, async () => {
  const u = await newUser();
  const access = pair(cookieOf(await login(u), 'tl_at'));
  const res = await request(app).post(api('/2fa/setup')).set('Cookie', access).expect(200);
  const url = new URL(res.body.otpauthUrl);
  assert.equal(url.protocol, 'otpauth:');
  assert.equal(url.host, 'totp');
  assert.equal(decodeURIComponent(url.pathname), `/TaskLedger:${u.username}`);
  assert.equal(url.searchParams.get('issuer'), 'TaskLedger');
  const secret = url.searchParams.get('secret');
  assert.equal(secret.length, 32, 'bí mật 160 bit = 32 ký tự base32');
  assert.match(res.body.qrDataUrl, /^data:image\/png;base64,/);

  const [row] = await query('SELECT totp_secret_enc, totp_enabled FROM users WHERE id = ?', [u.id]);
  assert.ok(!row.totp_secret_enc.includes(secret), 'DB chỉ có bản mã');
  assert.equal(row.totp_enabled, 0);

  const bad = await request(app)
    .post(api('/2fa/enable'))
    .set('Cookie', access)
    .send({ code: wrongCode(secret) })
    .expect(400);
  assert.equal(bad.body.error.code, 'TOTP_INVALID');
  assert.equal((await query('SELECT totp_enabled FROM users WHERE id = ?', [u.id]))[0].totp_enabled, 0);
});

test('đã bật 2FA thì không ai thay được thiết bị: setup và enable lần hai trả 409', { skip }, async () => {
  const u = await newUser();
  const { access, secret } = await enrol(u);
  const again = await request(app).post(api('/2fa/setup')).set('Cookie', access).expect(409);
  assert.equal(again.body.error.code, 'TOTP_ALREADY_ENABLED');
  await request(app)
    .post(api('/2fa/enable'))
    .set('Cookie', access)
    .send({ code: codeAt(secret) })
    .expect(409);
});

test('2fa/setup và 2fa/enable cần phiên đăng nhập', { skip }, async () => {
  await request(app).post(api('/2fa/setup')).expect(401);
  await request(app).post(api('/2fa/enable')).send({ code: '123456' }).expect(401);
});

// ---------- Đăng nhập 2 bước ----------

test('đăng nhập 2 bước: mật khẩu cho cookie tạm, mã đúng mới cho phiên thật', { skip }, async () => {
  const u = await newUser();
  const { secret } = await enrol(u);

  const step1 = await login(u).expect(200);
  assert.deepEqual(step1.body, { next: 'TOTP' }, 'bước 1 chưa trả thông tin người dùng');
  assert.equal(cookieOf(step1, 'tl_at'), undefined, 'bước 1 chưa có phiên thật');
  const preRaw = cookieOf(step1, 'tl_pre');
  // Path là tiền tố của /api/v1/auth/login: mọi client đều lưu được, nhưng không đi theo API nghiệp vụ
  assert.match(preRaw, /Path=\/api\/v1\/auth;/);
  assert.match(preRaw, /HttpOnly/);
  const pre = pair(preRaw);

  // Cookie tạm không dùng thay phiên thật được
  await request(app)
    .get(api('/me'))
    .set('Cookie', 'tl_at=' + pre.split('=')[1])
    .expect(401);

  const step2 = await verify(pre, codeAt(secret)).expect(200);
  assert.equal(step2.body.next, 'DONE');
  assert.equal(step2.body.user.username, u.username);
  assert.ok(cookieOf(step2, 'tl_at'));
  assert.match(cookieOf(step2, 'tl_pre'), /^tl_pre=;/, 'cookie tạm bị xóa');
  await request(app)
    .get(api('/me'))
    .set('Cookie', pair(cookieOf(step2, 'tl_at')))
    .expect(200);
});

test('một mã chỉ dùng được một lần; mã của chu kỳ kế tiếp vẫn dùng được', { skip }, async () => {
  const u = await newUser();
  const { secret } = await enrol(u);
  const code = codeAt(secret);
  await verify(await preCookie(u), code).expect(200);

  const replay = await verify(await preCookie(u), code).expect(401);
  assert.equal(replay.body.error.code, 'TOTP_INVALID');

  await verify(await preCookie(u), codeAt(secret, 30)).expect(200);
});

test('hai request dùng cùng một mã gửi đồng thời: chỉ một request thành công', { skip }, async () => {
  const u = await newUser();
  const { secret } = await enrol(u);
  const [preA, preB] = [await preCookie(u), await preCookie(u)];
  const code = codeAt(secret);
  const results = await Promise.all([verify(preA, code), verify(preB, code)]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 401]);
});

test('mã lệch quá ±1 chu kỳ bị từ chối', { skip }, async () => {
  const u = await newUser();
  const { secret } = await enrol(u);
  const pre = await preCookie(u);
  await verify(pre, codeAt(secret, -90)).expect(401);
  await verify(pre, codeAt(secret, 90)).expect(401);
});

test('verify: thiếu cookie tạm trả 401, mã sai định dạng trả 400', { skip }, async () => {
  const res = await request(app).post(api('/2fa/verify')).send({ code: '123456' }).expect(401);
  assert.equal(res.body.error.code, 'PRE2FA_EXPIRED');
  const u = await newUser();
  await enrol(u);
  const pre = await preCookie(u);
  for (const code of ['12345', '1234567', 'abcdef', 123456]) {
    await request(app).post(api('/2fa/verify')).set('Cookie', pre).send({ code }).expect(400);
  }
});

// ---------- Khóa tài khoản tính cả sai mã 2FA ----------

test('sai mã 2FA 5 lần thì khóa; lúc khóa mã đúng cũng bị từ chối', { skip }, async () => {
  const u = await newUser();
  const { secret } = await enrol(u);
  const pre = await preCookie(u);
  for (let i = 0; i < 4; i++) await verify(pre, wrongCode(secret)).expect(401);
  const fifth = await verify(pre, wrongCode(secret)).expect(423);
  assert.equal(fifth.body.error.code, 'ACCOUNT_LOCKED');
  await verify(pre, codeAt(secret)).expect(423);
});

test('sai mật khẩu và sai mã 2FA cộng dồn vào cùng một bộ đếm', { skip }, async () => {
  const u = await newUser();
  const { secret } = await enrol(u);
  for (let i = 0; i < 3; i++) {
    await request(app).post(api('/login')).send({ username: u.username, password: 'sai' }).expect(401);
  }
  const pre = await preCookie(u); // mật khẩu đúng không xóa bộ đếm khi còn chờ mã 2FA
  await verify(pre, wrongCode(secret)).expect(401);
  await verify(pre, wrongCode(secret)).expect(423);
});

test('đăng nhập đủ 2 bước thì bộ đếm sai về 0', { skip }, async () => {
  const u = await newUser();
  const { secret } = await enrol(u);
  const pre = await preCookie(u);
  for (let i = 0; i < 4; i++) await verify(pre, wrongCode(secret)).expect(401);
  await verify(pre, codeAt(secret)).expect(200);
  const [row] = await query('SELECT failed_login_count FROM users WHERE id = ?', [u.id]);
  assert.equal(row.failed_login_count, 0);
});

test('còn mật khẩu tạm: qua 2FA rồi vẫn phải thiết lập (next SETUP)', { skip }, async () => {
  const u = await newUser({ mustChange: true });
  const { secret } = await enrol(u);
  const res = await verify(await preCookie(u), codeAt(secret)).expect(200);
  assert.equal(res.body.next, 'SETUP');
  assert.deepEqual(res.body.setup, { mustChangePassword: true, totpEnabled: true, done: false });
});

// ---------- Rà soát sau GĐ9 ----------

test(
  'verifyAndConsume dùng cùng một mốc thời gian cho kiểm mã và chu kỳ chống dùng lại',
  { skip },
  async () => {
    // Trước đây otplib tự lấy giờ hệ thống còn chu kỳ ghi vào DB tính theo tham số now: hai mốc rơi
    // vào hai chu kỳ khác nhau (ranh giới 30 giây) thì chu kỳ ghi lệch 1 và một mã dùng được 2 lần.
    const u = await newUser();
    const secret = authenticator.generateSecret(20);
    await query('UPDATE users SET totp_secret_enc = ? WHERE id = ?', [encryptSecret(secret, u.id), u.id]);
    const [row] = await query('SELECT * FROM users WHERE id = ?', [u.id]);
    const later = Date.now() + 5 * 60_000; // mốc cách giờ thật 10 chu kỳ
    const code = authenticator.clone({ epoch: later }).generate(secret);
    assert.equal(await verifyAndConsume(row, code, later), true, 'mã của mốc now phải được nhận');
    assert.equal(await verifyAndConsume(row, code, later), false, 'dùng lại phải bị từ chối');
    const [{ totp_last_step: step }] = await query('SELECT totp_last_step FROM users WHERE id = ?', [u.id]);
    assert.equal(Number(step), Math.floor(later / 30_000), 'chu kỳ ghi đúng chu kỳ của mã');
  },
);

test(
  'mật khẩu đổi trong lúc đang chờ mã 2FA: cookie tạm của mật khẩu cũ hết hiệu lực',
  { skip },
  async () => {
    const u = await newUser();
    const { secret } = await enrol(u);
    const pre = await preCookie(u); // đã qua bước mật khẩu với mật khẩu cũ
    // Quản trị viên đặt lại mật khẩu (hoặc chính người dùng đổi trên thiết bị khác)
    await query('UPDATE users SET password_hash = ? WHERE id = ?', [
      await hashPassword('Mat-Khau-Moi@2026'),
      u.id,
    ]);
    const res = await verify(pre, codeAt(secret)).expect(401);
    assert.equal(res.body.error.code, 'PRE2FA_EXPIRED');
  },
);
