// Kiểm thử CSRF double-submit (M02-R06), giới hạn tần suất và header bảo mật (M02-R15).
// Chạy trên app THẬT (không qua testApp của helpers.js). User thử tiền tố "m02c_".
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { app } from '../src/app.js';
import { testApp } from './helpers.js';
import { pool, ping, query } from '../src/db/pool.js';
import { provider } from '../src/chain/provider.js';
import { hashPassword } from '../src/auth/password.js';
import { AUTH_RATE_LIMIT } from '../src/auth/rateLimit.js';

const dbUp = await ping();
const skip = !dbUp && 'MySQL chưa chạy';
const PASSWORD = 'Chong-Gia-Mao@2026';
const passwordHash = dbUp ? await hashPassword(PASSWORD) : null;
let seq = 0;

after(async () => {
  if (dbUp) await query('DELETE FROM users WHERE username LIKE ?', ['m02c\\_%']);
  provider.destroy();
  await pool.end();
});

async function newUser() {
  const u = { id: randomUUID(), username: 'm02c_' + Date.now().toString(36) + seq++ };
  await query(
    "INSERT INTO users (id, username, display_name, password_hash, role, clearance) VALUES (?, ?, 'Người thử CSRF', ?, 'STAFF', 1)",
    [u.id, u.username, passwordHash],
  );
  return u;
}
const api = path => '/api/v1/auth' + path;
const rawCookie = (res, name) => (res.headers['set-cookie'] || []).find(c => c.startsWith(name + '='));
const valueOf = (res, name) =>
  rawCookie(res, name)
    ?.split(';')[0]
    .slice(name.length + 1);

/** Đăng nhập như trình duyệt, trả các cookie phiên và token csrf server cấp. */
async function login(u) {
  const res = await request(testApp)
    .post(api('/login'))
    .send({ username: u.username, password: PASSWORD })
    .expect(200);
  return { res, at: valueOf(res, 'tl_at'), rt: valueOf(res, 'tl_rt'), csrf: valueOf(res, 'csrf') };
}

// ---------- CSRF ----------

test(
  'mở phiên thì cấp cookie csrf: JavaScript đọc được, nhưng chỉ gửi kèm request cùng trang',
  { skip },
  async () => {
    const a = await login(await newUser());
    const cookie = rawCookie(a.res, 'csrf');
    assert.doesNotMatch(cookie, /HttpOnly/, 'client phải đọc được để gắn vào header');
    assert.match(cookie, /Secure/);
    assert.match(cookie, /SameSite=Strict/);
    assert.match(a.csrf, /^[A-Za-z0-9_-]{43}$/, '32 byte ngẫu nhiên');
    const b = await login(await newUser());
    assert.notEqual(a.csrf, b.csrf);
  },
);

test('thiếu, sai hoặc chỉ có một nửa token CSRF: 403, request không được xử lý', { skip }, async () => {
  const s = await login(await newUser());
  const cases = [
    { cookie: `tl_at=${s.at}; csrf=${s.csrf}`, header: undefined }, // thiếu header
    { cookie: `tl_at=${s.at}`, header: s.csrf }, // thiếu cookie
    { cookie: `tl_at=${s.at}; csrf=${s.csrf}`, header: s.csrf.slice(0, -1) + 'x' }, // sai 1 ký tự
    { cookie: `tl_at=${s.at}; csrf=${s.csrf}`, header: s.csrf + 'x' }, // dài hơn
    { cookie: `tl_at=${s.at}; csrf=`, header: '' }, // cả hai rỗng
  ];
  for (const { cookie, header } of cases) {
    const req = request(app).post(api('/logout')).set('Cookie', cookie);
    if (header !== undefined) req.set('X-CSRF-Token', header);
    const res = await req.expect(403);
    assert.equal(res.body.error.code, 'CSRF_INVALID');
  }
  // Không lần nào đăng xuất được: phiên vẫn sống
  await request(app).get(api('/me')).set('Cookie', `tl_at=${s.at}`).expect(200);

  // Đúng cặp cookie + header thì qua
  await request(app)
    .post(api('/logout'))
    .set('Cookie', `tl_at=${s.at}; csrf=${s.csrf}`)
    .set('X-CSRF-Token', s.csrf)
    .expect(204);
  await request(app).get(api('/me')).set('Cookie', `tl_at=${s.at}`).expect(401);
});

test(
  'refresh thiếu token CSRF: 403 và refresh token KHÔNG bị tiêu (csrf chạy trước route)',
  { skip },
  async () => {
    const s = await login(await newUser());
    await request(app).post(api('/refresh')).set('Cookie', `tl_rt=${s.rt}`).expect(403);
    const ok = await request(app)
      .post(api('/refresh'))
      .set('Cookie', `tl_rt=${s.rt}; csrf=${s.csrf}`)
      .set('X-CSRF-Token', s.csrf)
      .expect(200);
    assert.equal(valueOf(ok, 'csrf'), s.csrf, 'refresh giữ nguyên token csrf, chỉ gia hạn');
  },
);

test('2fa/setup thiếu token CSRF: 403, không ghi bí mật vào DB', { skip }, async () => {
  const u = await newUser();
  const s = await login(u);
  await request(app).post(api('/2fa/setup')).set('Cookie', `tl_at=${s.at}`).expect(403);
  const [row] = await query('SELECT totp_secret_enc FROM users WHERE id = ?', [u.id]);
  assert.equal(row.totp_secret_enc, null);
});

test('route chưa tồn tại cũng bị kiểm CSRF trước (403, không phải 404): csrf đứng trước mọi router', async () => {
  for (const method of ['post', 'put', 'patch', 'delete']) {
    const res = await request(app)[method]('/api/v1/khong-ton-tai/123').expect(403);
    assert.equal(res.body.error.code, 'CSRF_INVALID');
  }
  await request(app).get('/api/v1/khong-ton-tai/123').expect(404); // GET không kiểm
});

test(
  'login và 2fa/verify được miễn (chưa có phiên); biến thể đường dẫn không được miễn',
  { skip },
  async () => {
    const u = await newUser();
    const fromIp = ipApp('203.0.113.200');
    await request(fromIp).post(api('/login')).send({ username: u.username, password: PASSWORD }).expect(200);
    const verify = await request(fromIp).post(api('/2fa/verify')).send({ code: '123456' }).expect(401);
    assert.equal(verify.body.error.code, 'PRE2FA_EXPIRED', 'qua được CSRF, bị chặn ở bước kiểm phiên tạm');
    // Express coi /login/ và /LOGIN là cùng route, nhưng danh sách miễn so nguyên chuỗi → bị kiểm
    for (const path of ['/login/', '/LOGIN', '/2fa/verify/']) {
      await request(fromIp).post(api(path)).send({ username: u.username, password: PASSWORD }).expect(403);
    }
  },
);

test('form HTML từ trang khác không gửi được JSON: login nhận body rỗng và trả 400', async () => {
  const res = await request(ipApp('203.0.113.201'))
    .post(api('/login'))
    .type('form')
    .send({ username: 'a', password: 'b' })
    .expect(400);
  assert.equal(res.body.error.code, 'VALIDATION');
});

// ---------- Giới hạn tần suất ----------

/** App thật, nhưng mọi request coi như đến từ một IP cố định (bộ đếm tách biệt giữa các test). */
function ipApp(ip) {
  return express()
    .use((req, _res, next) => {
      Object.defineProperty(req, 'ip', { value: ip, configurable: true });
      next();
    })
    .use(app);
}

test('login: request thứ 11 trong một phút từ cùng IP bị 429, kể cả đúng mật khẩu', { skip }, async () => {
  const u = await newUser();
  const attacker = ipApp('203.0.113.10');
  for (let i = 0; i < AUTH_RATE_LIMIT; i++) {
    const res = await request(attacker)
      .post(api('/login'))
      .send({ username: `khong-co-${i}`, password: 'x' });
    assert.notEqual(res.status, 429, `request thứ ${i + 1}`);
  }
  const blocked = await request(attacker)
    .post(api('/login'))
    .send({ username: u.username, password: PASSWORD })
    .expect(429);
  assert.equal(blocked.body.error.code, 'RATE_LIMITED');
  assert.ok(Number(blocked.headers['retry-after']) > 0, 'có header Retry-After');
  assert.equal(rawCookie(blocked, 'tl_at'), undefined);

  // IP khác không bị ảnh hưởng
  await request(ipApp('203.0.113.11'))
    .post(api('/login'))
    .send({ username: u.username, password: PASSWORD })
    .expect(200);
});

test('2fa/verify có bộ đếm riêng, cũng 10 request mỗi phút mỗi IP', async () => {
  const attacker = ipApp('203.0.113.20');
  for (let i = 0; i < AUTH_RATE_LIMIT; i++) {
    await request(attacker).post(api('/2fa/verify')).send({ code: '000000' }).expect(401);
  }
  await request(attacker).post(api('/2fa/verify')).send({ code: '000000' }).expect(429);
  // Đã hết lượt verify nhưng login vẫn còn lượt (bộ đếm riêng)
  await request(attacker).post(api('/login')).send({}).expect(400);
});

test('chỉ login và 2fa/verify bị giới hạn, endpoint khác không', async () => {
  const client = ipApp('203.0.113.30');
  for (let i = 0; i < AUTH_RATE_LIMIT + 5; i++) await request(client).get(api('/me')).expect(401);
});

// ---------- Header bảo mật (mục 10.4) ----------

test('header bảo mật: HSTS, nosniff, no-referrer, Permissions-Policy, CSP chặn nhúng khung', async () => {
  const res = await request(app).get('/api/v1/health');
  assert.equal(res.headers['strict-transport-security'], 'max-age=31536000; includeSubDomains');
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  assert.equal(res.headers['referrer-policy'], 'no-referrer');
  assert.equal(res.headers['permissions-policy'], 'camera=(), microphone=(), geolocation=()');
  assert.match(res.headers['content-security-policy'], /frame-ancestors 'none'/);
  assert.equal(res.headers['x-powered-by'], undefined);
});

test('mọi response API cấm lưu bộ nhớ đệm (Cache-Control: no-store), kể cả khi lỗi', async () => {
  for (const path of ['/api/v1/health', '/api/v1/auth/me', '/api/v1/me/keys', '/api/v1/khong-co']) {
    const res = await request(app).get(path);
    assert.equal(res.headers['cache-control'], 'no-store', path);
  }
});

test('request sai charset hoặc Content-Encoding: trả 4xx, không coi là lỗi hệ thống', async () => {
  const original = console.error;
  let logged = 0;
  console.error = () => logged++;
  try {
    const charset = await request(ipApp('203.0.113.40'))
      .post(api('/login'))
      .set('Content-Type', 'application/json; charset=latin1')
      .send('{"username":"a","password":"b"}');
    assert.equal(charset.status, 415);
    const encoding = await request(ipApp('203.0.113.41'))
      .post(api('/login'))
      .set('Content-Type', 'application/json')
      .set('Content-Encoding', 'kieu-nen-la')
      .send('{}');
    assert.equal(encoding.status, 415);
    assert.equal(encoding.body.error.code, 'BAD_REQUEST');
  } finally {
    console.error = original;
  }
  assert.equal(logged, 0, 'không in stack trace');
});
