// Khóa tài khoản khi đăng nhập sai nhiều lần (mục 10.2, M02-R03).
//
//   Mỗi lần sai mật khẩu (GĐ4: cả sai mã 2FA): failed_login_count + 1.
//   failed_login_count đạt 5: lock_until = bây giờ + 15 phút, lock_count + 1, failed_login_count về 0.
//   lock_count đạt 3: status = LOCKED (khóa hẳn, chỉ Quản trị viên mở được).
//   Đăng nhập đầy đủ thành công: failed_login_count và lock_count về 0.
import { LIMITS } from '@taskledger/shared';
import { query, withTransaction } from '../platform/pool.js';
import { httpError } from '../platform/http.js';

const LOCK_MS = LIMITS.LOCK_MINUTES * 60 * 1000;

/**
 * Trạng thái khóa hiện tại của user (dòng lấy từ bảng users).
 * null: không bị khóa. { permanent: true }: khóa hẳn. { retryAfterSec }: khóa tạm.
 */
export function lockState(user, now = Date.now()) {
  if (user.status === 'LOCKED') return { permanent: true };
  const until = user.lock_until ? new Date(user.lock_until).getTime() : 0;
  if (until > now) return { permanent: false, retryAfterSec: Math.ceil((until - now) / 1000) };
  return null;
}

/** Lỗi 423 trả cho người dùng khi tài khoản đang bị khóa. */
export function lockedError(state) {
  if (state.permanent) {
    return httpError(423, 'ACCOUNT_PERM_LOCKED', 'Tài khoản đã bị khóa. Liên hệ Quản trị viên để mở khóa.');
  }
  const minutes = Math.ceil(state.retryAfterSec / 60);
  return httpError(
    423,
    'ACCOUNT_LOCKED',
    `Tài khoản tạm khóa do đăng nhập sai nhiều lần. Thử lại sau ${minutes} phút.`,
    { retryAfterSec: state.retryAfterSec },
  );
}

/**
 * Ghi nhận một lần sai. Chạy trong transaction và khóa dòng user (SELECT ... FOR UPDATE):
 * nhiều request sai gửi cùng lúc được xếp hàng, không request nào làm mất lần đếm của request khác.
 * Trả trạng thái khóa sau lần sai này (null nếu chưa bị khóa).
 */
export function recordFailure(userId, now = Date.now()) {
  return withTransaction(async conn => {
    const [rows] = await conn.execute(
      'SELECT status, lock_until, failed_login_count, lock_count FROM users WHERE id = ? FOR UPDATE',
      [userId],
    );
    const user = rows[0];
    if (!user) return null;
    // Request đến trước đã khóa tài khoản rồi: không đếm thêm.
    const already = lockState(user, now);
    if (already) return already;

    const failed = user.failed_login_count + 1;
    if (failed < LIMITS.LOGIN_FAIL_LOCK) {
      await conn.execute('UPDATE users SET failed_login_count = ? WHERE id = ?', [failed, userId]);
      return null;
    }

    const lockCount = user.lock_count + 1;
    const permanent = lockCount >= LIMITS.LOCKS_BEFORE_PERMANENT;
    await conn.execute(
      'UPDATE users SET failed_login_count = 0, lock_count = ?, lock_until = ?, status = ? WHERE id = ?',
      [lockCount, new Date(now + LOCK_MS), permanent ? 'LOCKED' : user.status, userId],
    );
    // justLocked: chính lần sai này làm khóa (để ghi nhật ký ACCOUNT_LOCKED đúng một lần)
    return permanent
      ? { permanent: true, justLocked: true }
      : { permanent: false, retryAfterSec: LOCK_MS / 1000, justLocked: true };
  });
}

/** Đăng nhập đầy đủ thành công: xóa mọi bộ đếm. */
export async function resetCounters(userId) {
  await query(
    'UPDATE users SET failed_login_count = 0, lock_count = 0, lock_until = NULL, last_login_at = UTC_TIMESTAMP(3) WHERE id = ?',
    [userId],
  );
}

/**
 * Trạng thái khóa đọc bằng SELECT ... FOR UPDATE: phải chờ mọi recordFailure đang giữ hoặc xếp hàng
 * trước trên dòng này ghi xong. Gọi sau khi bí mật đã đúng, trước khi cấp phiên: các lần đoán song
 * song nhờ vậy được xử lý như lần lượt (lần đúng chỉ được nhận nếu đứng trước lần sai thứ 5).
 */
export function confirmLockState(userId, now = Date.now()) {
  return withTransaction(async conn => {
    const [rows] = await conn.execute('SELECT status, lock_until FROM users WHERE id = ? FOR UPDATE', [
      userId,
    ]);
    return rows[0] ? lockState(rows[0], now) : null;
  });
}
