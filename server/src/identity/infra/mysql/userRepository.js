// Repository của bảng users (identity/infra): MỌI câu SQL đụng tới bảng users của phần identity nằm ở
// đây. Lớp application chỉ gọi các hàm này qua port UserRepository (application/port/ports.js), không
// biết có MySQL.
//
// Hàm trả về dòng của bảng (tên cột snake_case). Đổi sang dạng trả cho client là việc của present.
// Mọi câu SQL tham số hóa bằng dấu ?.
import { query, withTransaction } from './db.js';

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

// ---------- Thành viên nhiệm vụ (M05) ----------

/**
 * Đủ để kiểm quyền xem nhiệm vụ: vai trò, cấp mật, trạng thái, kèm tên hiển thị (tên người gửi chat).
 * Không lấy cột bí mật nào.
 */
export async function findAccessProfile(userId) {
  const rows = await query('SELECT id, role, clearance, status, display_name FROM users WHERE id = ?', [
    userId,
  ]);
  return rows[0] || null;
}

/**
 * Chuỗi "?, ?, ?" đủ cho n giá trị, để viết IN (...) mà vẫn tham số hóa từng giá trị. Ghép SỐ LƯỢNG dấu
 * hỏi vào câu SQL thì an toàn: không có giá trị nào của người dùng đi vào chuỗi SQL.
 */
const placeholdersFor = values => values.map(() => '?').join(', ');

/** Tên hiển thị của nhiều người một lần: [{ id, display_name }]. Danh sách rỗng thì khỏi hỏi database. */
export async function findDisplayNames(userIds) {
  if (userIds.length === 0) return [];
  return query('SELECT id, display_name FROM users WHERE id IN (' + placeholdersFor(userIds) + ')', userIds);
}

/**
 * Khóa ký của nhiều người, gồm khóa ĐANG dùng và các khóa ĐÃ THÔI dùng (cấp lại khóa, A GĐ10), để phần
 * nhiệm vụ chọn đúng khóa còn hiệu lực lúc ghi mỗi dòng nhật ký.
 * @returns {Promise<{ currentRows: {id, signing_public_key}[], retiredRows: {user_id, signing_public_key, retired_at}[] }>}
 */
export async function findSigningKeyHistory(userIds) {
  if (userIds.length === 0) return { currentRows: [], retiredRows: [] };
  const placeholders = placeholdersFor(userIds);
  const [currentRows, retiredRows] = await Promise.all([
    query('SELECT id, signing_public_key FROM users WHERE id IN (' + placeholders + ')', userIds),
    query(
      'SELECT user_id, signing_public_key, retired_at FROM retired_user_keys WHERE user_id IN (' +
        placeholders +
        ') ORDER BY retired_at',
      userIds,
    ),
  ]);
  return { currentRows, retiredRows };
}

/**
 * Phần CÔNG KHAI của nhiều tài khoản cho bản sao IPFS (A GĐ2 bản sao): ai là ai (tên, vai trò, cấp
 * mật, trạng thái) và các khóa công khai, kể cả khóa đã thôi dùng, để node follower kiểm được chữ ký
 * của từng hành động và công cụ khôi phục dựng lại được danh bạ.
 *
 * Liệt kê RÕ từng cột, không SELECT *: bản sao nằm ở máy của bên khác, nên tuyệt đối không có
 * password_hash, bí mật 2FA, số lần đăng nhập sai, thời điểm đăng nhập. Khôi phục xong, Quản trị viên
 * cấp mật khẩu tạm mới và người dùng thiết lập lại 2FA.
 * @returns {Promise<{ userRows: object[], retiredRows: object[] }>}
 */
export async function findReplicaProfiles(userIds) {
  if (userIds.length === 0) return { userRows: [], retiredRows: [] };
  const placeholders = placeholdersFor(userIds);
  const [userRows, retiredRows] = await Promise.all([
    query(
      'SELECT id, username, display_name, role, clearance, status, public_key, signing_public_key, created_at FROM users WHERE id IN (' +
        placeholders +
        ') ORDER BY id',
      userIds,
    ),
    query(
      'SELECT id, user_id, public_key, signing_public_key, retired_at, retired_by FROM retired_user_keys WHERE user_id IN (' +
        placeholders +
        ') ORDER BY user_id, retired_at, id',
      userIds,
    ),
  ]);
  return { userRows, retiredRows };
}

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

// ---------- Khóa tài khoản khi đăng nhập sai (M02-R03). Luật nằm ở domain/lockout.js ----------

/**
 * Ghi nhận một lần sai, AN TOÀN khi có nhiều request sai cùng lúc.
 *
 * Vì sao phải khóa dòng: 5 request sai gửi cùng lúc mà mỗi request đều đọc failed_login_count = 4 rồi
 * ghi 5, thì cả 5 lần sai chỉ được đếm là 1. SELECT ... FOR UPDATE bắt các request đó xếp hàng: request
 * sau phải chờ request trước COMMIT xong mới đọc được, nên đọc đúng số đã tăng.
 *
 * @param decideOutcome hàm thuần (domain/lockout.js failureOutcome): nhận dòng vừa đọc, trả
 *                      { changes, state }. Repository chỉ đọc, gọi hàm đó, rồi ghi lại changes.
 * @returns state mà decideOutcome trả (null nếu không có user)
 */
export function recordLoginFailure(userId, decideOutcome) {
  return withTransaction(async connection => {
    const [rows] = await connection.execute(
      'SELECT status, lock_until, failed_login_count, lock_count FROM users WHERE id = ? FOR UPDATE',
      [userId],
    );
    if (!rows[0]) return null;

    const { changes, state } = decideOutcome(rows[0]);
    if (changes) {
      // Tên cột lấy từ danh sách cố định này, không bao giờ từ dữ liệu người dùng gửi
      const allowedColumns = ['failed_login_count', 'lock_count', 'lock_until', 'status'];
      const columns = allowedColumns.filter(column => column in changes);
      const setClause = columns.map(column => column + ' = ?').join(', ');
      await connection.execute('UPDATE users SET ' + setClause + ' WHERE id = ?', [
        ...columns.map(column => changes[column]),
        userId,
      ]);
    }
    return state;
  });
}

/**
 * Đọc status, lock_until SAU KHI mọi lần ghi sai đang chạy dở trên dòng này đã xong.
 *
 * Tình huống cần hàm này: kẻ tấn công gửi 20 lần đoán mật khẩu cùng lúc. Cả 20 request đều qua bước
 * kiểm khóa ở đầu (lúc đó chưa lần sai nào kịp ghi). Lần đoán trúng (nếu có) chạy tới đây khi 19 lần
 * kia đang xếp hàng ghi lần sai.
 *
 * Cách làm, từng bước:
 *   1. Mở transaction, SELECT ... FOR UPDATE dòng users của người này.
 *   2. FOR UPDATE phải đợi mọi transaction khác đang giữ (hoặc xếp hàng trước) trên dòng này COMMIT.
 *      Tức là các recordLoginFailure đến trước đều ghi xong rồi mới tới lượt câu đọc này.
 *   3. Đọc được trạng thái khóa MỚI NHẤT. Nếu 5 lần sai đến trước đã làm khóa tài khoản thì lần đúng
 *      này cũng bị từ chối, giống như các request chạy lần lượt từng cái một.
 *   4. Transaction chỉ đọc, không ghi gì, kết thúc ngay.
 * Không có bước này thì mỗi đợt tấn công thử được hàng chục mật khẩu thay vì 5.
 *
 * @returns dòng { status, lock_until } hoặc null nếu không có user
 */
export function readLockFieldsAfterPendingFailures(userId) {
  return withTransaction(async connection => {
    const [rows] = await connection.execute('SELECT status, lock_until FROM users WHERE id = ? FOR UPDATE', [
      userId,
    ]);
    return rows[0] || null;
  });
}

/** Đăng nhập đầy đủ thành công: xóa mọi bộ đếm sai, ghi giờ đăng nhập. */
export async function resetLoginCounters(userId) {
  await query(
    'UPDATE users SET failed_login_count = 0, lock_count = 0, lock_until = NULL, last_login_at = UTC_TIMESTAMP(3) WHERE id = ?',
    [userId],
  );
}

// ---------- 2FA ----------

/**
 * "Tiêu thụ" chu kỳ TOTP step: chỉ ghi được khi step lớn hơn chu kỳ đã dùng gần nhất. So sánh và ghi
 * nằm trong MỘT câu UPDATE có điều kiện, nên hai request dùng cùng một mã cùng lúc thì chỉ một thắng.
 * @returns true nếu ghi được (mã chưa từng dùng)
 */
export async function consumeTotpStep(userId, step) {
  const result = await query(
    'UPDATE users SET totp_last_step = ? WHERE id = ? AND (totp_last_step IS NULL OR totp_last_step < ?)',
    [step, userId, step],
  );
  return result.affectedRows === 1;
}
