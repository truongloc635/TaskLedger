// Kiểm thử phiên đăng nhập: refresh token xoay vòng, phát hiện dùng lại, đăng xuất (M02-R05).
// Chạy trên MySQL thật. User thử tiền tố "m02s_".
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import request from 'supertest';
// App bọc sẵn token CSRF và IP riêng cho mỗi request (xem helpers.js)
import { testApp as app } from './helpers.js';
import { pool, ping, query } from '../src/platform/pool.js';
import { hashPassword } from '../src/identity/infra/security/passwordHasher.js';
import { signAccessToken } from '../src/identity/infra/security/tokens.js';

const dbUp = await ping();
const skip = !dbUp && 'MySQL chưa chạy';
const PASSWORD = 'Phien-Dang-Nhap@2026';
const passwordHash = dbUp ? await hashPassword(PASSWORD) : null;
let seq = 0;

after(async () => {
  if (dbUp) await query('DELETE FROM users WHERE username LIKE ?', ['m02s\\_%']); // refresh_tokens xóa theo CASCADE
  await pool.end();
});

// ---------- Tiện ích ----------

async function newUser() {
  const u = { id: randomUUID(), username: 'm02s_' + Date.now().toString(36) + seq++ };
  await query(
    "INSERT INTO users (id, username, display_name, password_hash, role, clearance) VALUES (?, ?, 'Người thử phiên', ?, 'STAFF', 1)",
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
const sha256 = s => createHash('sha256').update(s).digest('hex');

/** Đăng nhập (user thử chưa bật 2FA nên một bước), trả { at, rt }. */
async function login(u) {
  const res = await request(app)
    .post(api('/login'))
    .send({ username: u.username, password: PASSWORD })
    .expect(200);
  return { at: valueOf(res, 'tl_at'), rt: valueOf(res, 'tl_rt') };
}
const me = at => request(app).get(api('/me')).set('Cookie', `tl_at=${at}`);
const refresh = rt => request(app).post(api('/refresh')).set('Cookie', `tl_rt=${rt}`);
const logout = cookie => request(app).post(api('/logout')).set('Cookie', cookie);

// ---------- Cấp phiên ----------

test('đăng nhập cấp refresh token 7 ngày trong cookie an toàn, DB chỉ lưu SHA-256', { skip }, async () => {
  const u = await newUser();
  const res = await request(app)
    .post(api('/login'))
    .send({ username: u.username, password: PASSWORD })
    .expect(200);
  const cookie = rawCookie(res, 'tl_rt');
  for (const attr of [/HttpOnly/, /Secure/, /SameSite=Strict/, /Path=\/api\/v1\/auth;/, /Max-Age=604800/]) {
    assert.match(cookie, attr);
  }
  const rt = valueOf(res, 'tl_rt');
  assert.match(rt, /^[A-Za-z0-9_-]{43}$/, '32 byte ngẫu nhiên, base64url');

  const rows = await query(
    'SELECT token_hash, expires_at, revoked_at FROM refresh_tokens WHERE user_id = ?',
    [u.id],
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].token_hash, sha256(rt));
  assert.notEqual(rows[0].token_hash, rt);
  assert.equal(rows[0].revoked_at, null);
  const days = (new Date(rows[0].expires_at) - Date.now()) / 86_400_000;
  assert.ok(days > 6.99 && days <= 7, `hết hạn sau ${days} ngày`);
});

test('access token ký đúng nhưng mã phiên không tồn tại thì bị từ chối', { skip }, async () => {
  const u = await newUser();
  await me(signAccessToken(u.id, randomUUID())).expect(401);
  await me(signAccessToken(u.id)).expect(401); // không có sid
});

test('access token của phiên người khác không dùng được (sid phải đúng chủ)', { skip }, async () => {
  const [a, b] = [await newUser(), await newUser()];
  await login(b);
  const [{ family_id: sidOfB }] = await query('SELECT family_id FROM refresh_tokens WHERE user_id = ?', [
    b.id,
  ]);
  await me(signAccessToken(a.id, sidOfB)).expect(401);
});

// ---------- Xoay vòng ----------

test('refresh: cấp cặp token mới, token cũ bị thu hồi, giữ nguyên family', { skip }, async () => {
  const u = await newUser();
  const first = await login(u);
  const res = await refresh(first.rt).expect(200);
  assert.equal(res.body.user.username, u.username);
  const next = { at: valueOf(res, 'tl_at'), rt: valueOf(res, 'tl_rt') };
  assert.ok(next.at && next.rt);
  assert.notEqual(next.rt, first.rt);

  const rows = await query(
    'SELECT token_hash, family_id, revoked_at FROM refresh_tokens WHERE user_id = ? ORDER BY id',
    [u.id],
  );
  assert.equal(rows.length, 2);
  assert.equal(rows[0].token_hash, sha256(first.rt));
  assert.notEqual(rows[0].revoked_at, null, 'token cũ đã thu hồi');
  assert.equal(rows[1].revoked_at, null);
  assert.equal(rows[0].family_id, rows[1].family_id);

  await me(next.at).expect(200);
  await me(first.at).expect(200); // access cũ vẫn dùng được tới khi hết 15 phút: cùng phiên, phiên còn sống
  await refresh(next.rt).expect(200); // token mới xoay vòng tiếp được
});

test('refresh không cần access token còn hạn', { skip }, async () => {
  const u = await newUser();
  const { rt } = await login(u);
  await request(app).post(api('/refresh')).set('Cookie', `tl_rt=${rt}; tl_at=het-han`).expect(200);
});

test(
  'refresh thiếu cookie, token rác hoặc token lạ: 401 SESSION_EXPIRED và xóa cookie',
  { skip },
  async () => {
    const none = await request(app).post(api('/refresh')).expect(401);
    assert.equal(none.body.error.code, 'SESSION_EXPIRED');
    assert.match(rawCookie(none, 'tl_rt'), /^tl_rt=;/);
    assert.match(rawCookie(none, 'tl_at'), /^tl_at=;/);
    for (const rt of ['rac', "' OR 1=1 --", 'A'.repeat(43)]) await refresh(rt).expect(401);
  },
);

test('refresh token hết hạn bị từ chối nhưng KHÔNG coi là dùng lại', { skip }, async () => {
  const u = await newUser();
  const old = await login(u);
  const other = await login(u);
  await query(
    'UPDATE refresh_tokens SET expires_at = UTC_TIMESTAMP(3) - INTERVAL 1 SECOND WHERE token_hash = ?',
    [sha256(old.rt)],
  );
  await refresh(old.rt).expect(401);
  await me(other.at).expect(200); // phiên khác không bị ảnh hưởng
  await refresh(other.rt).expect(200);
});

// ---------- Tiêu chí nghiệm thu 3: dùng lại token cũ ----------

test('dùng lại refresh token cũ thì mọi phiên của người đó bị thu hồi', { skip }, async () => {
  const u = await newUser();
  const laptop = await login(u);
  const phone = await login(u); // phiên thứ hai, family khác

  // Kẻ tấn công lấy được laptop.rt; người dùng thật xoay vòng trước
  const rotated = await refresh(laptop.rt).expect(200);
  const laptopNext = { at: valueOf(rotated, 'tl_at'), rt: valueOf(rotated, 'tl_rt') };

  // Kẻ tấn công gửi token cũ: bị từ chối, và hệ thống thu hồi mọi phiên
  const reuse = await refresh(laptop.rt).expect(401);
  assert.equal(reuse.body.error.code, 'SESSION_EXPIRED');

  for (const at of [laptop.at, laptopNext.at, phone.at]) await me(at).expect(401);
  await refresh(laptopNext.rt).expect(401);
  await refresh(phone.rt).expect(401);
  const [{ alive }] = await query(
    'SELECT COUNT(*) AS alive FROM refresh_tokens WHERE user_id = ? AND revoked_at IS NULL',
    [u.id],
  );
  assert.equal(Number(alive), 0);

  // Người dùng đăng nhập lại bình thường
  const again = await login(u);
  await me(again.at).expect(200);
});

test(
  'kẻ cắp xoay vòng trước: khi người dùng thật gửi token cũ, phiên của kẻ cắp cũng bị thu hồi',
  { skip },
  async () => {
    const u = await newUser();
    const victim = await login(u);
    const stolen = await refresh(victim.rt).expect(200);
    const thief = { at: valueOf(stolen, 'tl_at'), rt: valueOf(stolen, 'tl_rt') };

    await refresh(victim.rt).expect(401); // người dùng thật gửi token đã bị kẻ cắp xoay vòng
    await me(thief.at).expect(401);
    await refresh(thief.rt).expect(401);
  },
);

test('hai request refresh cùng một token đồng thời: chỉ một request thành công', { skip }, async () => {
  const u = await newUser();
  const { rt } = await login(u);
  const results = await Promise.all([refresh(rt), refresh(rt)]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 401]);
  // Request thua bị coi là dùng lại: thu hồi mọi phiên (client phải tránh gọi refresh song song)
  const winner = results.find(r => r.status === 200);
  await me(valueOf(winner, 'tl_at')).expect(401);
});

// ---------- Đăng xuất ----------

test('đăng xuất thu hồi phiên hiện tại ngay; phiên trên thiết bị khác vẫn dùng được', { skip }, async () => {
  const u = await newUser();
  const laptop = await login(u);
  const phone = await login(u);

  const res = await logout(`tl_at=${laptop.at}; tl_rt=${laptop.rt}`).expect(204);
  assert.match(rawCookie(res, 'tl_at'), /^tl_at=;/);
  assert.match(rawCookie(res, 'tl_rt'), /^tl_rt=;/);

  await me(laptop.at).expect(401); // access token còn hạn nhưng phiên đã đóng
  await me(phone.at).expect(200);
  const phoneNext = valueOf(await refresh(phone.rt).expect(200), 'tl_rt');

  // Token cuối của phiên đã đóng chỉ bị từ chối, không kéo theo thu hồi phiên khác
  await refresh(laptop.rt).expect(401);
  await refresh(phoneNext).expect(200);
});

test(
  'token ĐÃ XOAY VÒNG của một phiên đã đóng bị gửi lại: vẫn coi là dùng lại, thu hồi mọi phiên',
  { skip },
  async () => {
    const u = await newUser();
    const laptop = await login(u);
    const phone = await login(u);
    const laptopNext = await refresh(laptop.rt).expect(200);
    await logout(`tl_at=${valueOf(laptopNext, 'tl_at')}; tl_rt=${valueOf(laptopNext, 'tl_rt')}`).expect(204);

    await refresh(laptop.rt).expect(401); // token đã bị xoay vòng: chỉ bản sao bị đánh cắp mới còn gửi
    await me(phone.at).expect(401);
    await refresh(phone.rt).expect(401);
  },
);

test('đăng xuất khi access token đã hết hạn: tìm phiên qua refresh token', { skip }, async () => {
  const u = await newUser();
  const s = await login(u);
  await logout(`tl_at=het-han; tl_rt=${s.rt}`).expect(204);
  await me(s.at).expect(401);
  await refresh(s.rt).expect(401);
});

test('đăng xuất không có cookie vẫn trả 204', { skip }, async () => {
  await request(app).post(api('/logout')).expect(204);
});

// ---------- Tài khoản bị vô hiệu hóa ----------

test('tài khoản bị vô hiệu hóa: refresh bị từ chối và mọi phiên bị thu hồi', { skip }, async () => {
  const u = await newUser();
  const s = await login(u);
  await query("UPDATE users SET status = 'DISABLED' WHERE id = ?", [u.id]);
  await refresh(s.rt).expect(401);
  await query("UPDATE users SET status = 'ACTIVE' WHERE id = ?", [u.id]);
  await me(s.at).expect(401); // kích hoạt lại cũng không hồi sinh phiên cũ
});

// ---------- Hai tab, một trình duyệt: cookie bị tài khoản khác ghi đè ----------

test(
  'tab vẫn hiện người A nhưng cookie đã là của người B: 409 SESSION_USER_CHANGED, không làm thay B',
  { skip },
  async () => {
    const [leaderInTab1, staffInTab2] = [await newUser(), await newUser()];
    await login(leaderInTab1);
    const cookieNowInBrowser = await login(staffInTab2); // tab 2 đăng nhập, ghi đè cookie của tab 1

    // Tab 1 gửi request kèm id người nó đang hiển thị (A) nhưng cookie là của B
    const res = await me(cookieNowInBrowser.at).set('X-TaskLedger-User', leaderInTab1.id).expect(409);
    assert.equal(res.body.error.code, 'SESSION_USER_CHANGED');

    // Tab 2 (đúng người) và request không có header (công cụ, test cũ) vẫn chạy bình thường
    await me(cookieNowInBrowser.at).set('X-TaskLedger-User', staffInTab2.id).expect(200);
    await me(cookieNowInBrowser.at).expect(200);
  },
);
