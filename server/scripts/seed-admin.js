// npm run seed:admin (M01-R08): tạo tài khoản Quản trị viên đầu tiên từ SEED_ADMIN_PASSWORD trong .env.
// Chạy lại nhiều lần không tạo trùng: đã có tài khoản "admin" thì bỏ qua, không đổi mật khẩu.
// Dùng khi KHÔNG nạp database/04_seed_demo.sql (dữ liệu mẫu đã có sẵn admin).
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { ROLE } from '@taskledger/shared';
import { pool, query } from '../src/identity/infra/mysql/db.js'; // bảng users thuộc schema của identity (GĐ2c)
import { hashPassword } from '../src/identity/infra/security/passwordHasher.js';

const USERNAME = process.env.SEED_ADMIN_USERNAME || 'admin';

export async function seedAdmin(password, username = USERNAME) {
  if (!password || password.length < 12)
    throw new Error('SEED_ADMIN_PASSWORD trong .env phải có ít nhất 12 ký tự.');
  const existing = await query('SELECT id FROM users WHERE username = ?', [username]);
  if (existing.length) return { created: false, id: existing[0].id };

  const id = randomUUID();
  const hash = await hashPassword(password); // cùng tham số Argon2id với đăng nhập (M02-R02)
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
