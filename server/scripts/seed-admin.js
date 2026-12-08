// npm run seed:admin (M01-R08): tạo tài khoản Quản trị viên đầu tiên từ SEED_ADMIN_PASSWORD trong .env.
// Chạy lại nhiều lần không tạo trùng: đã có tài khoản "admin" thì bỏ qua, không đổi mật khẩu.
// Dùng khi KHÔNG nạp database/04_seed_demo.sql (dữ liệu mẫu đã có sẵn admin).
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import argon2 from 'argon2';
import { ROLE } from '@taskledger/shared';
import { pool, query } from '../src/db/pool.js';

const USERNAME = process.env.SEED_ADMIN_USERNAME || 'admin';
// Cùng tham số với gói M02 (M02-R02): argon2id, memoryCost 19 MiB, timeCost 2.
export const ARGON2_OPTS = Object.freeze({
  type: argon2.argon2id,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
});

export async function seedAdmin(password, username = USERNAME) {
  if (!password || password.length < 12)
    throw new Error('SEED_ADMIN_PASSWORD trong .env phải có ít nhất 12 ký tự.');
  const existing = await query('SELECT id FROM users WHERE username = ?', [username]);
  if (existing.length) return { created: false, id: existing[0].id };

  const id = randomUUID();
  const hash = await argon2.hash(password, ARGON2_OPTS);
  // INSERT IGNORE: hai lệnh chạy cùng lúc cũng không tạo trùng (username là UNIQUE).
  const r = await query(
    'INSERT IGNORE INTO users (id, username, display_name, password_hash, must_change_password, role, clearance) VALUES (?, ?, ?, ?, TRUE, ?, NULL)',
    [id, username, 'Quản trị hệ thống', hash, ROLE.ADMIN],
  );
  return { created: r.affectedRows === 1, id };
}

// Chỉ chạy khi gọi trực tiếp (npm run seed:admin); test import seedAdmin thì không chạy phần này.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { created } = await seedAdmin(process.env.SEED_ADMIN_PASSWORD);
    console.log(
      created
        ? `Đã tạo tài khoản ${USERNAME}. Mật khẩu: SEED_ADMIN_PASSWORD trong .env. Lần đăng nhập đầu phải đổi mật khẩu và bật 2FA.`
        : `Tài khoản ${USERNAME} đã có, không tạo lại.`,
    );
  } catch (err) {
    console.error(
      'Không tạo được tài khoản admin: ' +
        (err.code === 'ECONNREFUSED' ? 'MySQL chưa chạy (npm run db:up).' : err.message),
    );
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
