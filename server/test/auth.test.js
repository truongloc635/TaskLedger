// Kiểm thử gói M02: đăng nhập. Chạy trên MySQL thật, tự bỏ qua khi MySQL chưa chạy.
// Mỗi lần chạy tạo user thử tiền tố "m02t_" và xóa ở cuối.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import argon2 from 'argon2';
import { app } from '../src/app.js';
import { pool, ping, query } from '../src/db/pool.js';
import { provider } from '../src/chain/provider.js';

const dbUp = await ping();
const skip = !dbUp && 'MySQL chưa chạy';
const PASSWORD = 'Thu-Dang-Nhap@2026';
const staff = { id: randomUUID(), username: 'm02t_' + Date.now().toString(36) };

before(async () => {
  if (!dbUp) return;
  const hash = await argon2.hash(PASSWORD, { type: argon2.argon2id, memoryCost: 19456, timeCost: 2 });
  await query(
    "INSERT INTO users (id, username, display_name, password_hash, role, clearance) VALUES (?, ?, 'Nhân viên thử', ?, 'STAFF', 2)",
    [staff.id, staff.username, hash],
  );
});
after(async () => {
  if (dbUp) await query('DELETE FROM users WHERE username LIKE ?', ['m02t\\_%']);
  provider.destroy();
  await pool.end();
});

const login = body => request(app).post('/api/v1/auth/login').send(body);
// Lấy giá trị cookie tl_at từ response (supertest chạy HTTP nên không tự gửi lại cookie Secure)
const accessCookie = res => (res.headers['set-cookie'] || []).find(c => c.startsWith('tl_at='));

test('đăng nhập đúng: trả thông tin user và đặt cookie tl_at an toàn', { skip }, async () => {
  const res = await login({ username: staff.username, password: PASSWORD }).expect(200);
  assert.deepEqual(res.body.user, {
    id: staff.id,
    username: staff.username,
    displayName: 'Nhân viên thử',
    role: 'STAFF',
    clearance: 2,
  });
  const cookie = accessCookie(res);
  assert.ok(cookie, 'phải có cookie tl_at');
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /Secure/);
  assert.match(cookie, /SameSite=Strict/);
});

test('không bao giờ trả password_hash hay bí mật 2FA', { skip }, async () => {
  const res = await login({ username: staff.username, password: PASSWORD });
  const text = JSON.stringify(res.body);
  assert.doesNotMatch(text, /argon2|password|totp/i);
});

test('sai mật khẩu và sai username trả cùng một thông báo', { skip }, async () => {
  const wrongPass = await login({ username: staff.username, password: 'sai-mat-khau' }).expect(401);
  const wrongUser = await login({ username: 'khong_ton_tai_xyz', password: PASSWORD }).expect(401);
  assert.deepEqual(wrongPass.body, wrongUser.body);
  assert.equal(wrongPass.body.error.message, 'Sai thông tin đăng nhập.');
  assert.equal(accessCookie(wrongPass), undefined);
});

test('body thiếu hoặc sai kiểu trả 401, server không sập', { skip }, async () => {
  await login({}).expect(401);
  await login({ username: staff.username }).expect(401);
  await login({ username: ['a'], password: { $ne: 1 } }).expect(401);
  await request(app).post('/api/v1/auth/login').expect(401);
});

test('GET /auth/me có cookie trả đúng người, không có cookie trả 401', { skip }, async () => {
  const cookie = accessCookie(await login({ username: staff.username, password: PASSWORD }));
  const me = await request(app).get('/api/v1/auth/me').set('Cookie', cookie).expect(200);
  assert.equal(me.body.user.username, staff.username);

  await request(app).get('/api/v1/auth/me').expect(401);
});

test('GET /auth/me từ chối token giả hoặc ký bằng khóa khác', { skip }, async () => {
  const jwt = (await import('jsonwebtoken')).default;
  const forged = jwt.sign({ sub: staff.id }, 'khoa-cua-ke-tan-cong', { algorithm: 'HS256' });
  await request(app).get('/api/v1/auth/me').set('Cookie', `tl_at=${forged}`).expect(401);
  await request(app).get('/api/v1/auth/me').set('Cookie', 'tl_at=rac').expect(401);
});
