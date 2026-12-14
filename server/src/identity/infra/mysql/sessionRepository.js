// Truy vấn bảng refresh_tokens (M02-R05). Mỗi lần đăng nhập đầy đủ sinh ra một "family" (family_id):
// chuỗi refresh token nối tiếp nhau qua các lần xoay vòng. Mã phiên (sid trong access token) chính
// là family_id, nên thu hồi family là kết thúc phiên đó ngay, kể cả access token còn hạn.
//
// Mọi hàm nhận tham số db: pool (mặc định) hoặc connection đang trong withTransaction.
import { pool } from '../../../platform/pool.js';

const run = async (db, sql, params) => (await db.execute(sql, params))[0];

export function insertRefreshToken({ userId, familyId, tokenHash, expiresAt }, db = pool) {
  return run(
    db,
    'INSERT INTO refresh_tokens (user_id, family_id, token_hash, expires_at) VALUES (?, ?, ?, ?)',
    [userId, familyId, tokenHash, expiresAt],
  );
}

/** Khóa dòng token để hai request xoay vòng cùng một token không cùng thắng. */
export async function findByHashForUpdate(tokenHash, db) {
  const rows = await run(
    db,
    'SELECT id, user_id, family_id, expires_at, revoked_at FROM refresh_tokens WHERE token_hash = ? FOR UPDATE',
    [tokenHash],
  );
  return rows[0] || null;
}

/**
 * Token đã được xoay vòng: cùng family có token sinh SAU nó. Phân biệt với token cuối cùng của
 * một phiên đã đóng (đăng xuất, đổi mật khẩu, bị thu hồi), vốn không có token kế tiếp.
 */
export async function wasRotated(familyId, id, db = pool) {
  const rows = await run(db, 'SELECT 1 FROM refresh_tokens WHERE family_id = ? AND id > ? LIMIT 1', [
    familyId,
    id,
  ]);
  return rows.length > 0;
}

export function revokeToken(id, db = pool) {
  return run(
    db,
    'UPDATE refresh_tokens SET revoked_at = UTC_TIMESTAMP(3) WHERE id = ? AND revoked_at IS NULL',
    [id],
  );
}

/** { familyId, userId } của một refresh token còn hiệu lực (chưa thu hồi, chưa hết hạn), hoặc null. */
export async function findActiveFamily(tokenHash, db = pool) {
  const rows = await run(
    db,
    'SELECT family_id, user_id FROM refresh_tokens WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > UTC_TIMESTAMP(3)',
    [tokenHash],
  );
  return rows[0] ? { familyId: rows[0].family_id, userId: rows[0].user_id } : null;
}

/** Kết thúc một phiên (đăng xuất). */
export function revokeFamily(familyId, db = pool) {
  return run(
    db,
    'UPDATE refresh_tokens SET revoked_at = UTC_TIMESTAMP(3) WHERE family_id = ? AND revoked_at IS NULL',
    [familyId],
  );
}

/** Kết thúc mọi phiên của một người (token bị dùng lại, vô hiệu hóa tài khoản, đổi mật khẩu). */
export function revokeAllForUser(userId, db = pool) {
  return run(
    db,
    'UPDATE refresh_tokens SET revoked_at = UTC_TIMESTAMP(3) WHERE user_id = ? AND revoked_at IS NULL',
    [userId],
  );
}

/** Thu hồi mọi phiên của người dùng TRỪ phiên đang dùng (đổi mật khẩu). */
export function revokeOtherSessions(userId, keepFamilyId, db = pool) {
  return run(
    db,
    'UPDATE refresh_tokens SET revoked_at = UTC_TIMESTAMP(3) WHERE user_id = ? AND family_id <> ? AND revoked_at IS NULL',
    [userId, keepFamilyId],
  );
}

/** Phiên còn sống: family còn ít nhất một token chưa thu hồi, chưa hết hạn, đúng chủ. */
export async function isSessionActive(familyId, userId, db = pool) {
  const rows = await run(
    db,
    'SELECT 1 FROM refresh_tokens WHERE family_id = ? AND user_id = ? AND revoked_at IS NULL AND expires_at > UTC_TIMESTAMP(3) LIMIT 1',
    [familyId, userId],
  );
  return rows.length > 0;
}
