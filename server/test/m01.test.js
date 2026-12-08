// Kiểm thử gói M01: /api/v1/health (M01-R03) và npm run seed:admin (M01-R08).
// Cần .env (npm run env:init). Phần dùng MySQL tự bỏ qua khi MySQL chưa chạy.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import argon2 from 'argon2';
import { app } from '../src/app.js';
import { pool, ping, query } from '../src/db/pool.js';
import { seedAdmin } from '../scripts/seed-admin.js';
import { provider } from '../src/chain/provider.js';

const dbUp = await ping();
after(async () => {
  provider.destroy(); // ethers giữ timer khi node Hardhat chưa chạy, làm test không thoát
  await pool.end();
});

test('GET /api/v1/health trả ok, db, chain dạng boolean', async () => {
  const res = await request(app).get('/api/v1/health').expect(200);
  for (const k of ['ok', 'db', 'chain']) assert.equal(typeof res.body[k], 'boolean', k);
  assert.equal(res.body.ok, res.body.db && res.body.chain);
  assert.equal(res.body.chain, res.body.chainInfo.node && res.body.chainInfo.contract);
  assert.equal(res.body.db, dbUp);
});

test('đường dẫn API không tồn tại trả 404 dạng JSON, không lộ chi tiết', async () => {
  const res = await request(app).get('/api/v1/khong-co').expect(404);
  assert.equal(res.body.error.code, 'NOT_FOUND');
});

test('header bảo mật: không có X-Powered-By, có CSP', async () => {
  const res = await request(app).get('/api/v1/health');
  assert.equal(res.headers['x-powered-by'], undefined);
  assert.match(res.headers['content-security-policy'], /default-src 'self'/);
});

test(
  'seed:admin tạo admin đúng tham số và chạy lại không tạo trùng',
  { skip: !dbUp && 'MySQL chưa chạy' },
  async () => {
    const username = 'm01test_' + Date.now().toString(36);
    const password = 'Seed-Test-Password-123';
    try {
      const first = await seedAdmin(password, username);
      assert.equal(first.created, true);
      const second = await seedAdmin('Mat-khau-khac-hoan-toan-1', username);
      assert.deepEqual(second, { created: false, id: first.id });

      const rows = await query(
        'SELECT role, clearance, must_change_password, password_hash FROM users WHERE username = ?',
        [username],
      );
      assert.equal(rows.length, 1);
      assert.equal(rows[0].role, 'ADMIN');
      assert.equal(rows[0].clearance, null);
      assert.equal(rows[0].must_change_password, 1);
      assert.match(rows[0].password_hash, /^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
      assert.equal(
        await argon2.verify(rows[0].password_hash, password),
        true,
        'lần chạy thứ hai không được đổi mật khẩu',
      );
    } finally {
      await query('DELETE FROM users WHERE username = ?', [username]);
    }
  },
);

test('seed:admin từ chối mật khẩu quá ngắn', async () => {
  await assert.rejects(seedAdmin('ngan', 'khong_tao'), /ít nhất 12 ký tự/);
  await assert.rejects(seedAdmin(undefined, 'khong_tao'), /ít nhất 12 ký tự/);
});
