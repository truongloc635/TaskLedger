// Kiểm thử khóa tài khoản (M02-R03, tiêu chí nghiệm thu 1). Chạy trên MySQL thật.
// User thử tiền tố "m02l_" (khác auth.test.js vì node --test chạy các file song song).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
// App bọc sẵn token CSRF và IP riêng cho mỗi request (xem helpers.js)
import { testApp as app } from './helpers.js';
import { pool, ping, query } from '../src/db/pool.js';
import { provider } from '../src/chain/provider.js';
import { hashPassword } from '../src/auth/password.js';
import { lockState } from '../src/auth/lockout.js';

const dbUp = await ping();
const skip = !dbUp && 'MySQL chưa chạy';
const PASSWORD = 'Thu-Khoa-Tai-Khoan@2026';
const PREFIX = 'm02l_';
let seq = 0;

after(async () => {
  if (dbUp) await query('DELETE FROM users WHERE username LIKE ?', ['m02l\\_%']);
  provider.destroy();
  await pool.end();
});

async function newUser() {
  const u = { id: randomUUID(), username: PREFIX + Date.now().toString(36) + seq++ };
  await query(
    "INSERT INTO users (id, username, display_name, password_hash, role, clearance) VALUES (?, ?, 'Người thử khóa', ?, 'STAFF', 1)",
    [u.id, u.username, await hashPassword(PASSWORD)],
  );
  return u;
}
const login = (u, password) =>
  request(app).post('/api/v1/auth/login').send({ username: u.username, password });
const wrong = u => login(u, 'sai-mat-khau');
const counters = async u =>
  (
    await query('SELECT failed_login_count, lock_count, lock_until, status FROM users WHERE id = ?', [u.id])
  )[0];
// Giả lập đã qua 15 phút khóa
const expireLock = u =>
  query('UPDATE users SET lock_until = UTC_TIMESTAMP(3) - INTERVAL 1 SECOND WHERE id = ?', [u.id]);

// ---------- Hàm thuần ----------

test('lockState: phân biệt không khóa, khóa tạm, khóa hẳn', () => {
  const now = Date.parse('2026-12-08T10:00:00Z');
  assert.equal(lockState({ status: 'ACTIVE', lock_until: null }, now), null);
  assert.equal(lockState({ status: 'ACTIVE', lock_until: new Date(now - 1) }, now), null);
  assert.deepEqual(lockState({ status: 'ACTIVE', lock_until: new Date(now + 90_500) }, now), {
    permanent: false,
    retryAfterSec: 91,
  });
  assert.deepEqual(lockState({ status: 'LOCKED', lock_until: null }, now), { permanent: true });
});

// ---------- Qua API ----------

test('sai 4 lần chưa khóa; lần thứ 5 khóa 15 phút, trả 423 kèm thời gian còn lại', { skip }, async () => {
  const u = await newUser();
  for (let i = 1; i <= 4; i++) {
    const res = await wrong(u).expect(401);
    assert.equal(res.body.error.code, 'BAD_CREDENTIALS');
  }
  assert.equal((await counters(u)).failed_login_count, 4);

  const fifth = await wrong(u).expect(423);
  assert.equal(fifth.body.error.code, 'ACCOUNT_LOCKED');
  assert.equal(fifth.body.error.retryAfterSec, 900);
  assert.equal(fifth.headers['retry-after'], '900');
  assert.match(fifth.body.error.message, /15 phút/);

  const c = await counters(u);
  assert.equal(c.failed_login_count, 0);
  assert.equal(c.lock_count, 1);
  assert.equal(c.status, 'ACTIVE');
});

test('trong lúc khóa: mật khẩu ĐÚNG cũng bị từ chối, server không kiểm mật khẩu', { skip }, async () => {
  const u = await newUser();
  for (let i = 0; i < 5; i++) await wrong(u);
  const res = await login(u, PASSWORD).expect(423);
  assert.ok(res.body.error.retryAfterSec > 0 && res.body.error.retryAfterSec <= 900);
  assert.equal((await counters(u)).failed_login_count, 0, 'lần thử trong lúc khóa không được đếm');
});

test('hết 15 phút thì đăng nhập lại được và mọi bộ đếm về 0', { skip }, async () => {
  const u = await newUser();
  for (let i = 0; i < 5; i++) await wrong(u);
  await expireLock(u);
  await login(u, PASSWORD).expect(200);
  const c = await counters(u);
  assert.equal(c.failed_login_count, 0);
  assert.equal(c.lock_count, 0);
  assert.equal(c.lock_until, null);
});

test('đăng nhập đúng giữa chừng đưa bộ đếm về 0 (không cộng dồn qua lần thành công)', { skip }, async () => {
  const u = await newUser();
  for (let i = 0; i < 3; i++) await wrong(u);
  await login(u, PASSWORD).expect(200);
  for (let i = 0; i < 4; i++) await wrong(u).expect(401);
  assert.equal((await counters(u)).lock_count, 0);
});

test('bị khóa lần thứ 3 thì khóa hẳn: hết 15 phút vẫn không vào được', { skip }, async () => {
  const u = await newUser();
  for (let round = 1; round <= 3; round++) {
    for (let i = 0; i < 4; i++) await wrong(u).expect(401);
    const res = await wrong(u).expect(423);
    assert.equal(res.body.error.code, round < 3 ? 'ACCOUNT_LOCKED' : 'ACCOUNT_PERM_LOCKED');
    if (round < 3) await expireLock(u);
  }
  const c = await counters(u);
  assert.equal(c.status, 'LOCKED');
  assert.equal(c.lock_count, 3);

  await expireLock(u);
  const res = await login(u, PASSWORD).expect(423);
  assert.equal(res.body.error.code, 'ACCOUNT_PERM_LOCKED');
  assert.match(res.body.error.message, /Quản trị viên/);
  assert.equal(res.headers['retry-after'], undefined);
});

test('khóa hẳn thì phiên đang mở cũng mất hiệu lực', { skip }, async () => {
  const u = await newUser();
  const cookie = (await login(u, PASSWORD)).headers['set-cookie'].find(c => c.startsWith('tl_at='));
  await request(app).get('/api/v1/auth/me').set('Cookie', cookie).expect(200);
  await query("UPDATE users SET status = 'LOCKED' WHERE id = ?", [u.id]);
  await request(app).get('/api/v1/auth/me').set('Cookie', cookie).expect(401);
});

test('12 request sai gửi cùng lúc chỉ khóa đúng 1 lần, không mất lần đếm', { skip }, async () => {
  const u = await newUser();
  const results = await Promise.all(Array.from({ length: 12 }, () => wrong(u)));
  const statuses = results.map(r => r.status);
  assert.ok(statuses.includes(423), 'phải có request bị khóa');
  assert.ok(statuses.every(s => s === 401 || s === 423));
  const c = await counters(u);
  assert.equal(c.lock_count, 1, 'chỉ một lần khóa dù 12 request chạy song song');
  assert.equal(c.failed_login_count, 0);
});

test('sai với username không tồn tại không làm lỗi server', { skip }, async () => {
  for (let i = 0; i < 6; i++) {
    const res = await login({ username: 'm02l_khong_co_ai' }, 'sai').expect(401);
    assert.equal(res.body.error.code, 'BAD_CREDENTIALS');
  }
});

// ---------- Đoán song song (rà soát sau GĐ9) ----------
//
// Tình huống cần chặn: kẻ tấn công gửi hàng loạt lần đoán song song. Lần đoán trúng qua được bước kiểm
// khóa ở đầu request (lúc đó chưa khóa), rồi trong lúc nó chạy argon2 thì một lần sai khác làm tài
// khoản bị khóa. Bước kiểm lại khóa SAU argon2 (recheckLock) phải chặn nó.
//
// Bản cũ của test này gửi 30 lần sai cùng lúc rồi 30 ms sau gửi lần đúng, và GIẢ ĐỊNH lần đúng luôn
// tới sau lần sai thứ 5. Giả định đó không được bảo đảm (phụ thuộc thứ tự argon2 chạy trên 4 luồng và
// tốc độ database): khoảng 2/10 lần lần đúng tới trước, được nhận ĐÚNG theo thiết kế, và test báo đỏ
// oan. Bản này tự tạo đúng thời điểm "khóa đang được ghi" nên kết quả luôn như nhau.

test(
  'đoán trúng đúng lúc lần sai thứ 5 đang ghi: kiểm lại khóa sau argon2 chặn được (423)',
  { skip },
  async () => {
    const u = await newUser();
    // Giả làm request sai thứ 5 ĐANG ghi khóa: giữ khóa dòng user trong một transaction chưa commit.
    // SELECT thường của bước kiểm đầu không bị chặn và chỉ thấy dữ liệu đã commit (chưa khóa).
    const lockingConnection = await pool.getConnection();
    try {
      await lockingConnection.beginTransaction();
      await lockingConnection.execute('SELECT id FROM users WHERE id = ? FOR UPDATE', [u.id]);

      // .then() để request ĐI NGAY: request của supertest chỉ thực sự được gửi khi có người await hoặc
      // gọi .then(). Không có dòng này thì request đi sau khi khóa đã commit, bị chặn ở bước kiểm đầu,
      // và test không còn kiểm bước kiểm lại sau argon2 nữa.
      const correctGuess = login(u, PASSWORD).then(response => response);
      await new Promise(resolve => setTimeout(resolve, 300)); // request đã qua bước kiểm đầu, đang chạy argon2
      await lockingConnection.execute(
        'UPDATE users SET failed_login_count = 0, lock_count = 1, lock_until = ? WHERE id = ?',
        [new Date(Date.now() + 15 * 60 * 1000), u.id],
      );
      await lockingConnection.commit();

      const response = await correctGuess;
      assert.equal(
        response.status,
        423,
        `mật khẩu đúng phải bị chặn vì tài khoản đã khóa, nhận ${response.status}`,
      );
    } finally {
      lockingConnection.release();
    }
  },
);

test(
  'đoán song song 30 lần sai từ nhiều IP: tài khoản bị khóa, lần sai sau đó nhận 423',
  { skip },
  async () => {
    const u = await newUser();
    // Mỗi request một IP khác (testApp), như kẻ tấn công có nhiều máy để né giới hạn theo IP.
    const results = await Promise.all(Array.from({ length: 30 }, () => wrong(u)));

    assert.equal(results.filter(r => r.status === 200).length, 0);
    assert.ok(
      results.some(r => r.status === 423),
      'phải có lần sai bị chặn vì tài khoản đã khóa',
    );
    assert.ok(lockState((await query('SELECT status, lock_until FROM users WHERE id = ?', [u.id]))[0]));
  },
);
