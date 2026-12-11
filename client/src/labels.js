// Nhãn tiếng Việt và hàm định dạng dùng chung cho mọi màn hình (lấy từ hằng số của bản mẫu).
// Server và contract chỉ dùng mã (IN_PROGRESS, Accept...); đổi sang chữ cho người đọc ở một chỗ này,
// để cùng một trạng thái không bao giờ hiện hai cách viết khác nhau ở hai màn hình.

export const CLEARANCE_LABEL = { 1: 'Mật', 2: 'Tối mật', 3: 'Tuyệt mật' };

export const STATUS_LABEL = {
  PENDING_CHAIN: 'Chờ blockchain',
  ASSIGNED: 'Đã giao',
  IN_PROGRESS: 'Đang thực hiện',
  SUBMITTED: 'Đã nộp',
  COMPLETED: 'Hoàn thành',
  CANCELLED: 'Đã hủy',
};

export const ROLE_LABEL = { ADMIN: 'Quản trị viên', LEADER: 'Lãnh đạo', STAFF: 'Nhân viên' };

/** Tên hành động trên chain (enum Action của contract) và tên hàm contract tương ứng. */
export const ACTION_LABEL = {
  Create: 'Giao nhiệm vụ',
  Accept: 'Nhận nhiệm vụ',
  Feedback: 'Báo không thực hiện được',
  Submit: 'Nộp kết quả',
  Rework: 'Yêu cầu làm lại',
  Complete: 'Ghi nhận hoàn thành',
  Cancel: 'Hủy nhiệm vụ',
};
export const CONTRACT_FUNCTION = {
  Create: 'createTask',
  Accept: 'accept',
  Feedback: 'reportCannotDo',
  Submit: 'submit',
  Rework: 'requestRework',
  Complete: 'complete',
  Cancel: 'cancel',
};

/** Sự kiện của bảng access_logs (SC14). */
export const ACCESS_EVENT_LABEL = {
  LOGIN_SUCCESS: 'Đăng nhập thành công',
  LOGIN_FAIL: 'Đăng nhập sai',
  TOTP_FAIL: 'Sai mã 2FA',
  ACCOUNT_LOCKED: 'Khóa tạm 15 phút',
  ACCOUNT_PERM_LOCKED: 'Khóa hẳn',
  LOGOUT: 'Đăng xuất',
  PASSWORD_CHANGED: 'Đổi mật khẩu',
  WALLET_LINKED: 'Liên kết ví',
  TASK_OPENED: 'Mở nhiệm vụ',
  SUBMISSION_OPENED: 'Mở bài nộp',
  ADMIN_USER_CHANGED: 'Quản trị: sửa tài khoản',
  ADMIN_UNLOCK: 'Quản trị: mở khóa',
  DEMO_MODE_CHANGED: 'Đổi chế độ demo',
};

export const ZERO_HASH_TEXT = '0x' + '0'.repeat(64);

export const isClosedStatus = status => status === 'COMPLETED' || status === 'CANCELLED';

/**
 * Quá hạn: chưa kết thúc mà đã qua hạn chót (BR-03: chỉ là nhãn, không tự đổi trạng thái).
 * deadline từ server tính bằng GIÂY (cùng đơn vị với contract), Date.now() tính bằng mili giây.
 */
export const isOverdue = (task, nowMs = Date.now()) =>
  !isClosedStatus(task.status) && task.deadline * 1000 < nowMs;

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
export const formatDeadline = deadlineSeconds => formatDateTime(deadlineSeconds * 1000);

/** Rút gọn chuỗi dài (ví, hash): 0x7099…79c8. */
export const shorten = (text, headLength = 6, tailLength = 4) =>
  text ? text.slice(0, headLength) + '…' + text.slice(-tailLength) : '—';
