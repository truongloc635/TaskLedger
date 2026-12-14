// Luật của MỘT tài khoản (identity/domain). Chỉ là hàm thuần trên dữ liệu đã đọc lên: không đọc,
// không ghi database, nên test được mà không cần MySQL.
//
// "user" ở đây là một dòng của bảng users (tên cột snake_case như trong database).
import { ROLE } from '@taskledger/shared';
import { appError, ERROR_KIND } from '../../platform/errors.js';

export const USER_STATUS = Object.freeze({ ACTIVE: 'ACTIVE', LOCKED: 'LOCKED', DISABLED: 'DISABLED' });

export const isActive = user => user.status === USER_STATUS.ACTIVE;

/** Đã xong thiết lập lần đầu (M02-R07): đã đổi mật khẩu tạm và đã bật 2FA. */
export const isSetupDone = user => !user.must_change_password && Boolean(user.totp_enabled);

/** Việc còn phải làm ở bước thiết lập, để giao diện (M07) biết hiện màn hình nào. */
export const setupStatus = user => ({
  mustChangePassword: Boolean(user.must_change_password),
  totpEnabled: Boolean(user.totp_enabled),
  done: isSetupDone(user),
});

/** Đã tạo cặp khóa mã hóa chưa (bước 3 của SC03). */
export const hasKeys = user => user.public_key !== null && user.public_key !== undefined;

/**
 * Vai trò và cấp mật phải khớp nhau (ràng buộc chk_users_clearance của bảng users).
 * @returns {string|null} câu báo lỗi, hoặc null nếu hợp lệ
 */
export function roleClearanceProblem(role, clearance) {
  if (role === ROLE.ADMIN && clearance != null) return 'Quản trị viên không có cấp mật';
  if (role !== ROLE.ADMIN && clearance == null) return 'Lãnh đạo, Nhân viên phải có cấp mật 1-3';
  return null;
}

/** Quản trị viên không có cấp mật: khi so cao thấp thì coi như cấp 0. */
export const clearanceLevel = (role, clearance) => (role === ROLE.ADMIN ? 0 : clearance);

/**
 * Quản trị viên sửa vai trò, cấp mật, trạng thái của một tài khoản (M02-R11, R12, R13).
 * Tính ra trạng thái MỚI và những gì đã đổi, chưa ghi gì cả. Vi phạm luật thì ném lỗi.
 *
 * @param current dòng users hiện tại của người bị sửa
 * @param change  { role?, clearance?, status? } Quản trị viên gửi lên (clearance: null là "bỏ cấp mật")
 * @param actorId id của Quản trị viên đang sửa
 */
export function planAccountChange(current, change, actorId) {
  // Không tự hạ quyền hay tự vô hiệu hóa: tránh hệ thống mất Quản trị viên cuối cùng
  if (current.id === actorId && (change.role !== undefined || change.status !== undefined)) {
    throw appError(
      ERROR_KIND.CONFLICT,
      'CANNOT_CHANGE_SELF',
      'Không thể tự đổi vai trò hoặc trạng thái của chính mình.',
    );
  }
  // LOCKED do cơ chế khóa tự đặt, chỉ gỡ bằng chức năng mở khóa (để bộ đếm cũng được xóa)
  if (current.status === USER_STATUS.LOCKED && change.status === USER_STATUS.ACTIVE) {
    throw appError(ERROR_KIND.CONFLICT, 'USE_UNLOCK', 'Tài khoản đang bị khóa. Hãy dùng chức năng mở khóa.');
  }

  const role = change.role ?? current.role;
  // Chuyển sang ADMIN thì bỏ cấp mật; từ ADMIN sang vai trò khác thì phải gửi cấp mật mới.
  // change.clearance === null là "bỏ cấp mật": chỉ hợp lệ với ADMIN, để roleClearanceProblem báo lỗi.
  let clearance;
  if (role === ROLE.ADMIN || change.clearance === null) {
    clearance = change.clearance ?? null;
  } else {
    clearance = change.clearance ?? current.clearance;
  }
  const problem = roleClearanceProblem(role, clearance);
  if (problem) throw appError(ERROR_KIND.INVALID, 'VALIDATION', problem);

  const status = change.status ?? current.status;

  const changedFields = [];
  if (role !== current.role) changedFields.push('ROLE');
  if (clearance !== current.clearance) changedFields.push('CLEARANCE');
  if (status !== current.status) changedFields.push('STATUS');

  const oldLevel = clearanceLevel(current.role, current.clearance);
  const newLevel = clearanceLevel(role, clearance);

  return {
    role,
    clearance,
    status,
    changedFields,
    // M02-R12: hạ cấp mật thì phải kiểm người này còn trong nhiệm vụ mật cao hơn không
    isLoweringClearance: newLevel < oldLevel,
    newLevel,
    isNewlyDisabled: status === USER_STATUS.DISABLED && current.status !== USER_STATUS.DISABLED,
    isRoleChanged: role !== current.role,
  };
}
