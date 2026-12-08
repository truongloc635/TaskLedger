// Truy vấn bảng users (gói M02). Mọi câu SQL tham số hóa bằng dấu ?.
import { query } from './pool.js';

export async function findByUsername(username) {
  const rows = await query('SELECT * FROM users WHERE username = ?', [username]);
  return rows[0] || null;
}

export async function findById(id) {
  const rows = await query('SELECT * FROM users WHERE id = ?', [id]);
  return rows[0] || null;
}

/** Chỉ những trường được phép trả ra ngoài: không bao giờ có password_hash hay bí mật 2FA. */
export const toPublicUser = u => ({
  id: u.id,
  username: u.username,
  displayName: u.display_name,
  role: u.role,
  clearance: u.clearance,
});
