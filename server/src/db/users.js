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

/** Lưu bí mật TOTP (đã mã hóa) chờ kích hoạt. Chỉ ghi được khi 2FA chưa bật. */
export async function setPendingTotpSecret(id, encSecret) {
  const r = await query(
    'UPDATE users SET totp_secret_enc = ?, totp_last_step = NULL WHERE id = ? AND totp_enabled = FALSE',
    [encSecret, id],
  );
  return r.affectedRows === 1;
}

export async function enableTotp(id) {
  await query('UPDATE users SET totp_enabled = TRUE WHERE id = ?', [id]);
}

/** Đặt mật khẩu mới (đã băm): tắt cờ phải đổi mật khẩu tạm, xóa bộ đếm sai. */
export async function updatePassword(id, passwordHash) {
  await query(
    'UPDATE users SET password_hash = ?, must_change_password = FALSE, failed_login_count = 0 WHERE id = ?',
    [passwordHash, id],
  );
}

/** Lưu khóa mã hóa. Chỉ ghi được MỘT lần (M02-R10): trả false nếu đã có khóa. */
export async function setKeysOnce(id, publicKey, encPrivateKey) {
  const r = await query(
    'UPDATE users SET public_key = ?, enc_private_key = ? WHERE id = ? AND public_key IS NULL',
    [JSON.stringify(publicKey), JSON.stringify(encPrivateKey), id],
  );
  return r.affectedRows === 1;
}

export async function findKeys(id) {
  const rows = await query('SELECT public_key, enc_private_key FROM users WHERE id = ?', [id]);
  return rows[0] || null;
}

/** Đã xong thiết lập lần đầu (M02-R07): đã đổi mật khẩu tạm và đã bật 2FA. */
export const isSetupDone = u => !u.must_change_password && Boolean(u.totp_enabled);

/** Chỉ những trường được phép trả ra ngoài: không bao giờ có password_hash hay bí mật 2FA. */
export const toPublicUser = u => ({
  id: u.id,
  username: u.username,
  displayName: u.display_name,
  role: u.role,
  clearance: u.clearance,
});

/** Việc còn phải làm ở bước thiết lập, để giao diện (M07) biết hiện màn hình nào. */
export const setupStatus = u => ({
  mustChangePassword: Boolean(u.must_change_password),
  totpEnabled: Boolean(u.totp_enabled),
  done: isSetupDone(u),
});
