// Luật khóa tài khoản khi đăng nhập sai nhiều lần (mục 10.2, M02-R03). Hàm thuần.
//
//   Mỗi lần sai mật khẩu hoặc sai mã 2FA: failed_login_count + 1.
//   failed_login_count đạt 5: lock_until = bây giờ + 15 phút, lock_count + 1, failed_login_count về 0.
//   lock_count đạt 3: status = LOCKED (khóa hẳn, chỉ Quản trị viên mở được).
//   Đăng nhập đầy đủ thành công: failed_login_count và lock_count về 0.
//
// Phần ĐỌC/GHI database (khóa dòng bằng FOR UPDATE để các request song song không làm mất lần đếm của
// nhau) nằm ở infra/mysql/userRepository.js. Ở đây chỉ tính "sau lần sai này thì thành thế nào".
import { LIMITS } from '@taskledger/shared';
import { appError, ERROR_KIND } from '../../platform/errors.js';
import { USER_STATUS } from './user.js';

export const LOCK_MS = LIMITS.LOCK_MINUTES * 60 * 1000;

/**
 * Trạng thái khóa hiện tại (user: dòng users, cần status và lock_until).
 * @returns null: không bị khóa. { permanent: true }: khóa hẳn. { permanent: false, retryAfterSec }: khóa tạm.
 */
export function lockState(user, now = Date.now()) {
  if (user.status === USER_STATUS.LOCKED) return { permanent: true };
  const lockedUntil = user.lock_until ? new Date(user.lock_until).getTime() : 0;
  if (lockedUntil > now) return { permanent: false, retryAfterSec: Math.ceil((lockedUntil - now) / 1000) };
  return null;
}

/** Lỗi trả cho người dùng khi tài khoản đang bị khóa (present đổi thành 423 kèm Retry-After). */
export function lockedError(state) {
  if (state.permanent) {
    return appError(
      ERROR_KIND.LOCKED,
      'ACCOUNT_PERM_LOCKED',
      'Tài khoản đã bị khóa. Liên hệ Quản trị viên để mở khóa.',
    );
  }
  const minutes = Math.ceil(state.retryAfterSec / 60);
  return appError(
    ERROR_KIND.LOCKED,
    'ACCOUNT_LOCKED',
    `Tài khoản tạm khóa do đăng nhập sai nhiều lần. Thử lại sau ${minutes} phút.`,
    { retryAfterSec: state.retryAfterSec },
  );
}

/**
 * Tính kết quả của MỘT lần sai, từ dòng users đọc ngay trước đó (đã khóa dòng).
 *
 * @param user dòng users: status, lock_until, failed_login_count, lock_count
 * @returns {{ changes: object|null, state: object|null }}
 *   changes: các cột cần ghi lại (null: không ghi gì)
 *   state:   trạng thái khóa SAU lần sai này (null: chưa bị khóa). justLocked = true nghĩa là chính lần
 *            sai này làm khóa, để ghi nhật ký ACCOUNT_LOCKED đúng một lần.
 */
export function failureOutcome(user, now = Date.now()) {
  // Request đến trước đã khóa tài khoản rồi: không đếm thêm.
  const alreadyLocked = lockState(user, now);
  if (alreadyLocked) return { changes: null, state: alreadyLocked };

  const failedCount = user.failed_login_count + 1;
  if (failedCount < LIMITS.LOGIN_FAIL_LOCK) {
    return { changes: { failed_login_count: failedCount }, state: null };
  }

  // Đủ 5 lần sai: khóa tạm 15 phút. Đây là lần khóa thứ 3 thì khóa hẳn.
  const lockCount = user.lock_count + 1;
  const permanent = lockCount >= LIMITS.LOCKS_BEFORE_PERMANENT;
  return {
    changes: {
      failed_login_count: 0,
      lock_count: lockCount,
      lock_until: new Date(now + LOCK_MS),
      status: permanent ? USER_STATUS.LOCKED : user.status,
    },
    state: permanent
      ? { permanent: true, justLocked: true }
      : { permanent: false, retryAfterSec: LOCK_MS / 1000, justLocked: true },
  };
}
