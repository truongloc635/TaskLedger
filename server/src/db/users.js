// Truy vấn bảng users (gói M02). Mọi câu SQL tham số hóa bằng dấu ?.
import { query, withTransaction } from '../platform/pool.js';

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

/**
 * Lưu hai khóa CÔNG KHAI (mã hóa, ký). Chỉ ghi được MỘT lần (M02-R10): trả false nếu đã có khóa.
 * A GĐ9: không còn khóa bí mật đã bọc; nó chỉ nằm trên thiết bị đã tạo khóa.
 */
export async function setKeysOnce(id, publicKey, signingPublicKey) {
  const r = await query(
    `UPDATE users SET public_key = ?, signing_public_key = ?
     WHERE id = ? AND public_key IS NULL`,
    [JSON.stringify(publicKey), JSON.stringify(signingPublicKey), id],
  );
  return r.affectedRows === 1;
}

export async function findKeys(id) {
  const rows = await query('SELECT public_key, signing_public_key FROM users WHERE id = ?', [id]);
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
  // hasKeys cho biết còn phải làm bước 3 của SC03 (tạo cặp khóa) hay sang thẳng SC04 (mở khóa).
  // Chỉ là có hay không, không trả khóa ra ở đây.
  hasKeys: u.public_key !== null && u.public_key !== undefined,
});

/** Việc còn phải làm ở bước thiết lập, để giao diện (M07) biết hiện màn hình nào. */
export const setupStatus = u => ({
  mustChangePassword: Boolean(u.must_change_password),
  totpEnabled: Boolean(u.totp_enabled),
  done: isSetupDone(u),
});

// ---------- Thành viên nhiệm vụ (M05) ----------

/**
 * Các thông tin cần để quyết định một người có được làm thành viên nhiệm vụ hay không: vai trò,
 * trạng thái, cấp mật, đã có khóa công khai chưa. Chỉ lấy đúng các cột này, không lấy password_hash
 * hay bí mật 2FA.
 */
export async function findTaskMemberCandidate(userId) {
  const candidateRows = await query(
    'SELECT id, role, status, clearance, public_key IS NOT NULL AS has_keys FROM users WHERE id = ?',
    [userId],
  );
  return candidateRows[0] || null;
}

/**
 * Nhân viên Lãnh đạo có thể chọn khi giao nhiệm vụ (M05-R03, R-ACL-03). Điều kiện:
 *   - vai trò STAFF, đang ACTIVE;
 *   - đã có khóa công khai: trình duyệt Lãnh đạo cần khóa này để BỌC khóa nhiệm vụ cho người đó.
 *     Chưa có khóa thì không bọc được, giao cho họ thì họ không bao giờ đọc được nhiệm vụ;
 *   - cấp mật >= minClearance (cấp mật của nhiệm vụ sắp giao).
 * Chỉ lấy đúng các cột cần, không bao giờ lấy password_hash, bí mật 2FA hay khóa bí mật đã bọc.
 */
export async function listStaffForAssignment(minClearance) {
  return query(
    "SELECT id, display_name, clearance, public_key FROM users WHERE role = 'STAFF' AND status = 'ACTIVE' AND public_key IS NOT NULL AND clearance >= ? ORDER BY display_name, id",
    [minClearance],
  );
}

// ---------- Quản trị tài khoản (M02-R11) ----------

export const ADMIN_PAGE_SIZE = 50;

// Chỉ các cột cần cho màn hình quản trị: không có password_hash, bí mật 2FA, khóa bí mật
const ADMIN_COLUMNS =
  'id, username, display_name, role, clearance, status, must_change_password, totp_enabled, public_key IS NOT NULL AS has_keys, failed_login_count, lock_count, lock_until, last_login_at, created_at';

/** Thoát ký tự đặc biệt của LIKE: tìm "50%" là tìm đúng chuỗi "50%", không phải "50" + bất kỳ. */
const likeContains = s => '%' + s.replace(/[\\%_]/g, '\\$&') + '%';

/**
 * Danh sách có lọc và phân trang. Câu SQL cố định: mỗi bộ lọc dạng (? IS NULL OR cột = ?), truyền
 * null để bỏ qua, nên không phải ghép chuỗi SQL theo bộ lọc nào đang bật.
 */
export async function listUsers({ q = null, role = null, status = null, page = 1 }) {
  const like = q ? likeContains(q) : null;
  const where =
    'WHERE (? IS NULL OR username LIKE ? OR display_name LIKE ?) AND (? IS NULL OR role = ?) AND (? IS NULL OR status = ?)';
  const params = [like, like, like, role, role, status, status];
  const [items, [{ total }]] = await Promise.all([
    query(
      'SELECT ' + ADMIN_COLUMNS + ' FROM users ' + where + ' ORDER BY created_at DESC, id LIMIT ? OFFSET ?',
      // mysql2 execute: LIMIT/OFFSET phải truyền dạng chuỗi
      [...params, String(ADMIN_PAGE_SIZE), String((page - 1) * ADMIN_PAGE_SIZE)],
    ),
    query('SELECT COUNT(*) AS total FROM users ' + where, params),
  ]);
  return { items, total: Number(total) };
}

export async function findAdminView(id) {
  const rows = await query('SELECT ' + ADMIN_COLUMNS + ' FROM users WHERE id = ?', [id]);
  return rows[0] || null;
}

/** Tạo tài khoản. Trả false nếu username đã có (UNIQUE). */
export async function insertUser({ id, username, displayName, passwordHash, role, clearance }) {
  try {
    await query(
      'INSERT INTO users (id, username, display_name, password_hash, must_change_password, role, clearance) VALUES (?, ?, ?, ?, TRUE, ?, ?)',
      [id, username, displayName, passwordHash, role, clearance],
    );
    return true;
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') return false;
    throw err;
  }
}

export async function updateRoleClearanceStatus(id, { role, clearance, status }) {
  await query('UPDATE users SET role = ?, clearance = ?, status = ? WHERE id = ?', [
    role,
    clearance,
    status,
    id,
  ]);
}

/** Mở khóa: xóa mọi bộ đếm; LOCKED (khóa hẳn) trở về ACTIVE, DISABLED giữ nguyên. */
export async function unlockUser(id) {
  await query(
    "UPDATE users SET failed_login_count = 0, lock_count = 0, lock_until = NULL, status = IF(status = 'LOCKED', 'ACTIVE', status) WHERE id = ?",
    [id],
  );
}

/**
 * Cấp lại khóa (A GĐ10): cất hai khóa công khai đang dùng vào retired_user_keys rồi bỏ chúng khỏi users,
 * để người dùng tạo cặp khóa mới trên thiết bị mới (PUT /me/keys lại ghi được vì public_key đã NULL).
 *
 * Cùng một transaction, khóa dòng users bằng FOR UPDATE:
 *   - Cất khóa cũ mà chưa kịp bỏ (hay ngược lại) thì lịch sử hỏng: bỏ mà không cất thì chữ ký cũ không
 *     còn khóa để kiểm; cất mà không bỏ thì người dùng không tạo được khóa mới.
 *   - Hai Quản trị viên bấm cùng lúc: người sau đợi, đọc thấy public_key đã NULL, trả false. Không cất
 *     trùng hai lần.
 * retired_at lấy giờ của Node (new Date(), ghi qua pool timezone 'Z'), đúng cách insertTaskEvent ghi
 * task_events.created_at. Hai cột cùng một đồng hồ thì phép so "dòng nhật ký ghi trước hay sau lúc thôi
 * dùng khóa" (db/taskEvents.js) mới đúng; dùng NOW() của MySQL thì lệch giờ hai máy là chọn sai khóa.
 * @returns {Promise<boolean>} false nếu tài khoản chưa có khóa (không có gì để cấp lại)
 */
export function retireUserKeys(userId, adminId) {
  return withTransaction(async connection => {
    const [rows] = await connection.execute(
      'SELECT public_key, signing_public_key FROM users WHERE id = ? FOR UPDATE',
      [userId],
    );
    const currentKeys = rows[0];
    if (!currentKeys?.public_key) return false;
    await connection.execute(
      `INSERT INTO retired_user_keys (user_id, public_key, signing_public_key, retired_at, retired_by)
       VALUES (?, ?, ?, ?, ?)`,
      [
        userId,
        JSON.stringify(currentKeys.public_key),
        currentKeys.signing_public_key ? JSON.stringify(currentKeys.signing_public_key) : null,
        new Date(),
        adminId,
      ],
    );
    await connection.execute('UPDATE users SET public_key = NULL, signing_public_key = NULL WHERE id = ?', [
      userId,
    ]);
    return true;
  });
}

/** Đặt mật khẩu tạm: bắt đổi ở lần đăng nhập sau. KHÔNG đụng tới 2FA và khóa mã hóa. */
export async function setTempPassword(id, passwordHash) {
  await query('UPDATE users SET password_hash = ?, must_change_password = TRUE WHERE id = ?', [
    passwordHash,
    id,
  ]);
}

/** Dạng trả cho màn hình quản trị (SC14). */
export const toAdminUser = u => ({
  id: u.id,
  username: u.username,
  displayName: u.display_name,
  role: u.role,
  clearance: u.clearance,
  status: u.status,
  mustChangePassword: Boolean(u.must_change_password),
  totpEnabled: Boolean(u.totp_enabled),
  hasKeys: Boolean(u.has_keys),
  failedLoginCount: u.failed_login_count,
  lockCount: u.lock_count,
  lockedUntil: u.lock_until && new Date(u.lock_until) > new Date() ? u.lock_until : null,
  lastLoginAt: u.last_login_at,
  createdAt: u.created_at,
});
