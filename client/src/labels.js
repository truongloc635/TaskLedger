// Nhãn tiếng Việt và hàm định dạng dùng chung cho mọi màn hình (lấy từ hằng số của bản mẫu).
// Server chỉ dùng mã (IN_PROGRESS, accept...); đổi sang chữ cho người đọc ở một chỗ này,
// để cùng một trạng thái không bao giờ hiện hai cách viết khác nhau ở hai màn hình.

export const CLEARANCE_LABEL = { 1: 'Mật', 2: 'Tối mật', 3: 'Tuyệt mật' };

export const STATUS_LABEL = {
  ASSIGNED: 'Đã giao',
  IN_PROGRESS: 'Đang thực hiện',
  SUBMITTED: 'Đã nộp',
  COMPLETED: 'Hoàn thành',
  CANCELLED: 'Đã hủy',
};

export const ROLE_LABEL = { ADMIN: 'Quản trị viên', LEADER: 'Lãnh đạo', STAFF: 'Nhân viên' };

/**
 * Tên hành động trong nhật ký task_events (T1 đến T7). Lấy từ shared/ để server và trình duyệt dùng
 * đúng một bảng tên, không gõ lại.
 */
export { TASK_ACTION_LABEL as ACTION_LABEL } from '@taskledger/shared';

/** Sự kiện của bảng access_logs (SC14). */
export const ACCESS_EVENT_LABEL = {
  LOGIN_SUCCESS: 'Đăng nhập thành công',
  LOGIN_FAIL: 'Đăng nhập sai',
  TOTP_FAIL: 'Sai mã 2FA',
  ACCOUNT_LOCKED: 'Khóa tạm 15 phút',
  ACCOUNT_PERM_LOCKED: 'Khóa hẳn',
  LOGOUT: 'Đăng xuất',
  PASSWORD_CHANGED: 'Đổi mật khẩu',
  WALLET_LINKED: 'Liên kết ví (bản blockchain cũ)', // còn trong nhật ký cũ, bản tập trung không ghi nữa
  TASK_OPENED: 'Mở nhiệm vụ',
  SUBMISSION_OPENED: 'Mở bài nộp',
  ADMIN_USER_CHANGED: 'Quản trị: sửa tài khoản',
  ADMIN_UNLOCK: 'Quản trị: mở khóa',
  DEMO_MODE_CHANGED: 'Đổi chế độ demo',
};

export const ZERO_HASH_TEXT = '0x' + '0'.repeat(64);

export const isClosedStatus = status => status === 'COMPLETED' || status === 'CANCELLED';

/**
 * Hạn chót ra mili giây. Server trả deadline dạng chuỗi ISO (cột DATETIME của MySQL, ví dụ
 * "2026-12-24T10:00:00.000Z"), còn form giao việc và formHash dùng số GIÂY (body.deadline). Nhận cả
 * hai dạng ở một chỗ này: trước đây giao diện nhân thẳng chuỗi ISO với 1000 ra NaN, hạn chót hiện
 * "Invalid Date" và cờ Quá hạn không bao giờ bật.
 */
export const deadlineToMs = deadline =>
  typeof deadline === 'number' ? deadline * 1000 : Date.parse(deadline);

/** Quá hạn: chưa kết thúc mà đã qua hạn chót (BR-03: chỉ là nhãn, không tự đổi trạng thái). */
export const isOverdue = (task, nowMs = Date.now()) =>
  !isClosedStatus(task.status) && deadlineToMs(task.deadline) < nowMs;

/** Ngày giờ kiểu Việt Nam: 15/12/2026 09:30. Nhận Date, chuỗi ISO hay số mili giây. */
export const formatDateTime = value =>
  value === null || value === undefined
    ? '—'
    : new Date(value).toLocaleString('vi-VN', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });

/** Hạn chót (giây Unix) ra chuỗi ngày giờ. */
export const formatDeadline = deadline => formatDateTime(deadlineToMs(deadline));

/** Rút gọn chuỗi dài (ví, hash): 0x7099…79c8. */
export const shorten = (text, headLength = 6, tailLength = 4) =>
  text ? text.slice(0, headLength) + '…' + text.slice(-tailLength) : '—';
