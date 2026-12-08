// Kiểm thử nhật ký truy cập (M02-R14) và tiêu chí nghiệm thu 5: không lộ mật khẩu, token, mã 2FA.
// Chạy trên MySQL thật. User thử tiền tố "m02a_". access_logs không xóa được (ứng dụng chỉ có quyền
// INSERT, SELECT), nên mỗi test lọc log theo username riêng của nó.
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
import { logAccess } from '../src/auth/index.js';

const dbUp = await ping();
const skip = !dbUp && 'MySQL chưa chạy';
const PASSWORD = 'Nhat-Ky-Truy-Cap@2026';
const passwordHash = dbUp ? await hashPassword(PASSWORD) : null;
const UA = 'TaskLedger-Test/1.0';
let seq = 0;

after(async () => {
  if (dbUp) await query('DELETE FROM users WHERE username LIKE ?', ['m02a\\_%']);
  provider.destroy();
  await pool.end();
});

// ---------- Tiện ích ----------

const uniqueName = () => 'm02a_' + Date.now().toString(36) + seq++;

/** totp: true → tài khoản đã thiết lập xong, đăng nhập phải qua bước 2FA. */
async function newUser({ totp = false } = {}) {
  const u = {
    id: randomUUID(),
    username: uniqueName(),
    secret: totp ? authenticator.generateSecret(20) : null,
  };
  await query(
    "INSERT INTO users (id, username, display_name, password_hash, must_change_password, totp_secret_enc, totp_enabled, role, clearance) VALUES (?, ?, 'Người thử nhật ký', ?, FALSE, ?, ?, 'STAFF', 1)",
    [u.id, u.username, passwordHash, totp ? encryptSecret(u.secret, u.id) : null, totp],
  );
  return u;
}
const api = path => '/api/v1/auth' + path;
const post = (path, body, cookie) => {
  const r = request(app).post(api(path)).set('User-Agent', UA);
  if (cookie) r.set('Cookie', cookie);
  return body === undefined ? r : r.send(body);
};
const login = (u, password = PASSWORD) => post('/login', { username: u.username, password });
const cookiePair = (res, name) =>
  (res.headers['set-cookie'] || []).find(c => c.startsWith(name + '='))?.split(';')[0];
const logsOf = username =>
  query(
    'SELECT event, target, user_id, username, ip, user_agent FROM access_logs WHERE username = ? ORDER BY id',
    [username],
  );
const events = async username => (await logsOf(username)).map(r => [r.event, r.target]);

// ---------- Ghi đủ sự kiện ----------

test(
  'đăng nhập 2 bước: ghi LOGIN_FAIL, TOTP_FAIL, LOGIN_SUCCESS, LOGOUT kèm IP và trình duyệt',
  { skip },
  async () => {
    const u = await newUser({ totp: true });
    await login(u, 'sai-mat-khau').expect(401);
    const step1 = await login(u).expect(200);
    const pre = cookiePair(step1, 'tl_pre');
    await post('/2fa/verify', { code: '000000' }, pre).expect(401);
    const ok = await post('/2fa/verify', { code: authenticator.generate(u.secret) }, pre).expect(200);
    await post('/logout', undefined, cookiePair(ok, 'tl_at')).expect(204);

    assert.deepEqual(await events(u.username), [
      ['LOGIN_FAIL', 'BAD_PASSWORD'],
      ['TOTP_FAIL', 'LOGIN'],
      ['LOGIN_SUCCESS', null],
      ['LOGOUT', null],
    ]);
    for (const row of await logsOf(u.username)) {
      assert.equal(row.user_id, u.id);
      assert.match(row.ip, /^198\.18\./, 'IP của request (testApp gán IP giả)');
      assert.equal(row.user_agent, UA);
    }
  },
);

test('đúng mật khẩu nhưng chưa qua 2FA thì CHƯA ghi LOGIN_SUCCESS', { skip }, async () => {
  const u = await newUser({ totp: true });
  await login(u).expect(200);
  assert.deepEqual(await events(u.username), []);
});

test('tên đăng nhập không tồn tại: ghi tên đã gõ, user_id NULL', { skip }, async () => {
  const name = uniqueName();
  await post('/login', { username: name, password: 'gi-cung-duoc' }).expect(401);
  const rows = await logsOf(name);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].event, 'LOGIN_FAIL');
  assert.equal(rows[0].target, 'UNKNOWN_USER');
  assert.equal(rows[0].user_id, null);
});

test('tài khoản bị vô hiệu hóa: ghi LOGIN_FAIL lý do ACCOUNT_INACTIVE', { skip }, async () => {
  const u = await newUser();
  await query("UPDATE users SET status = 'DISABLED' WHERE id = ?", [u.id]);
  await login(u).expect(401);
  assert.deepEqual(await events(u.username), [['LOGIN_FAIL', 'ACCOUNT_INACTIVE']]);
});

test(
  'khóa tài khoản: ACCOUNT_LOCKED ghi đúng một lần; thử tiếp lúc khóa ghi LOGIN_FAIL',
  { skip },
  async () => {
    const u = await newUser();
    for (let i = 0; i < 4; i++) await login(u, 'sai').expect(401);
    await login(u, 'sai').expect(423);
    await login(u).expect(423); // đúng mật khẩu lúc đang khóa
    assert.deepEqual(await events(u.username), [
      ...Array(5).fill(['LOGIN_FAIL', 'BAD_PASSWORD']),
      ['ACCOUNT_LOCKED', null],
      ['LOGIN_FAIL', 'ACCOUNT_LOCKED'],
    ]);
  },
);

test('lần khóa thứ 3 ghi ACCOUNT_PERM_LOCKED', { skip }, async () => {
  const u = await newUser();
  await query('UPDATE users SET lock_count = 2 WHERE id = ?', [u.id]);
  for (let i = 0; i < 4; i++) await login(u, 'sai').expect(401);
  await login(u, 'sai').expect(423);
  const evs = (await events(u.username)).map(e => e[0]);
  assert.equal(evs.at(-1), 'ACCOUNT_PERM_LOCKED');
  assert.ok(!evs.includes('ACCOUNT_LOCKED'));
});

test('sai mã 2FA khi kích hoạt cũng ghi TOTP_FAIL', { skip }, async () => {
  const u = await newUser();
  const access = cookiePair(await login(u).expect(200), 'tl_at');
  await post('/2fa/setup', undefined, access).expect(200);
  await post('/2fa/enable', { code: '000000' }, access).expect(400);
  assert.deepEqual(await events(u.username), [
    ['LOGIN_SUCCESS', null],
    ['TOTP_FAIL', 'ENABLE_2FA'],
  ]);
});

test('dùng lại refresh token cũ: ghi LOGIN_FAIL lý do REFRESH_TOKEN_REUSE', { skip }, async () => {
  const u = await newUser();
  const rt = cookiePair(await login(u).expect(200), 'tl_rt');
  await post('/refresh', undefined, rt).expect(200);
  await post('/refresh', undefined, rt).expect(401);
  assert.deepEqual((await events(u.username)).at(-1), ['LOGIN_FAIL', 'REFRESH_TOKEN_REUSE']);
});

test('đăng xuất 2 lần hoặc khi chưa đăng nhập: chỉ ghi một LOGOUT', { skip }, async () => {
  const u = await newUser();
  const at = cookiePair(await login(u).expect(200), 'tl_at');
  await post('/logout', undefined, at).expect(204);
  await post('/logout', undefined, at).expect(204);
  await post('/logout').expect(204);
  assert.deepEqual(await events(u.username), [
    ['LOGIN_SUCCESS', null],
    ['LOGOUT', null],
  ]);
});

// ---------- Hàm logAccess cho các gói khác ----------

test('logAccess: ghi được mã đối tượng, từ chối sự kiện ngoài danh sách', { skip }, async () => {
  const u = await newUser();
  const taskId = randomUUID();
  const req = { ip: '10.0.0.7', get: () => UA };
  await logAccess('TASK_OPENED', { userId: u.id, username: u.username, targetId: taskId }, req);
  assert.deepEqual(await events(u.username), [['TASK_OPENED', taskId]]);
  await assert.rejects(logAccess('PASSWORD_SEEN', { username: u.username }, req), /không hợp lệ/);
});

test('ứng dụng không sửa hay xóa được nhật ký (quyền MySQL chỉ INSERT, SELECT)', { skip }, async () => {
  await assert.rejects(query("UPDATE access_logs SET username = 'xoa-dau-vet' WHERE id = 1"), {
    code: 'ER_TABLEACCESS_DENIED_ERROR',
  });
  await assert.rejects(query('DELETE FROM access_logs WHERE id = 1'), {
    code: 'ER_TABLEACCESS_DENIED_ERROR',
  });
});

// ---------- Tiêu chí nghiệm thu 5 ----------

test('quét access_logs và console: không có mật khẩu, token, cookie hay mã 2FA', { skip }, async () => {
  // Bắt mọi thứ server in ra console trong suốt luồng
  const printed = [];
  const methods = ['log', 'info', 'warn', 'error', 'debug'];
  const original = Object.fromEntries(methods.map(m => [m, console[m]]));
  for (const m of methods)
    console[m] = (...args) => printed.push(args.map(a => a?.stack ?? String(a)).join(' '));

  const u = await newUser({ totp: true });
  const secrets = [PASSWORD, 'Mat-Khau-Sai-Rat-Dai-123', u.secret];
  try {
    // Sai mật khẩu, JSON hỏng chứa mật khẩu, body thừa trường, đăng nhập 2 bước, refresh, dùng lại, đăng xuất
    await login(u, 'Mat-Khau-Sai-Rat-Dai-123').expect(401);
    await request(app)
      .post(api('/login'))
      .set('Content-Type', 'application/json')
      .send(`{"username":"${u.username}","password":"${PASSWORD}"`)
      .expect(400);
    await post('/login', { username: u.username, password: PASSWORD, admin: true }).expect(400);
    const step1 = await login(u).expect(200);
    const pre = cookiePair(step1, 'tl_pre');
    const wrong = String((Number(authenticator.generate(u.secret)) + 1) % 1_000_000).padStart(6, '0');
    await post('/2fa/verify', { code: wrong }, pre).expect(401);
    const code = authenticator.generate(u.secret);
    const ok = await post('/2fa/verify', { code }, pre).expect(200);
    const at = cookiePair(ok, 'tl_at');
    const rt = cookiePair(ok, 'tl_rt');
    const next = await post('/refresh', undefined, rt).expect(200);
    await post('/refresh', undefined, rt).expect(401); // dùng lại
    await post('/logout', undefined, `${at}; ${cookiePair(next, 'tl_rt')}`).expect(204);

    secrets.push(
      wrong,
      code,
      ...[pre, at, rt, cookiePair(next, 'tl_at'), cookiePair(next, 'tl_rt')].map(c => c.split('=')[1]),
    );
  } finally {
    Object.assign(console, original);
  }

  const rows = await query('SELECT * FROM access_logs WHERE username = ?', [u.username]);
  // Dùng lại token đã thu hồi mọi phiên, nên lần đăng xuất cuối không còn gì để đóng (không có LOGOUT)
  assert.deepEqual(
    rows.map(r => r.event),
    ['LOGIN_FAIL', 'TOTP_FAIL', 'LOGIN_SUCCESS', 'LOGIN_FAIL'],
  );
  const logText = JSON.stringify(rows);
  const consoleText = printed.join('\n');
  for (const s of secrets) {
    assert.ok(s && s.length >= 6, 'bí mật cần tìm phải có giá trị');
    assert.ok(!logText.includes(s), `access_logs chứa bí mật: ${s.slice(0, 4)}...`);
    assert.ok(!consoleText.includes(s), `console chứa bí mật: ${s.slice(0, 4)}...`);
  }
});
