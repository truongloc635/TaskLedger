/** Hằng số dùng chung. Mọi gói import từ đây, không tự gõ lại chuỗi. */

export const ROLE = Object.freeze({ ADMIN: 'ADMIN', LEADER: 'LEADER', STAFF: 'STAFF' });
export const ROLE_LABEL = Object.freeze({ ADMIN: 'Quản trị viên', LEADER: 'Lãnh đạo', STAFF: 'Nhân viên' });

export const CLEARANCE = Object.freeze({ MAT: 1, TOI_MAT: 2, TUYET_MAT: 3 });
export const CLEARANCE_LABEL = Object.freeze({ 1: 'Mật', 2: 'Tối mật', 3: 'Tuyệt mật' });

export const TASK_STATUS = Object.freeze({
  PENDING_CHAIN: 'PENDING_CHAIN',
  ASSIGNED: 'ASSIGNED',
  IN_PROGRESS: 'IN_PROGRESS',
  SUBMITTED: 'SUBMITTED',
  COMPLETED: 'COMPLETED',
  CANCELLED: 'CANCELLED',
});
export const TASK_STATUS_LABEL = Object.freeze({
  PENDING_CHAIN: 'Chờ xác nhận',
  ASSIGNED: 'Đã giao',
  IN_PROGRESS: 'Đang thực hiện',
  SUBMITTED: 'Đã nộp',
  COMPLETED: 'Hoàn thành',
  CANCELLED: 'Đã hủy',
});
export const isClosed = status => status === TASK_STATUS.COMPLETED || status === TASK_STATUS.CANCELLED;

/** Thứ tự enum Action trong TaskLedger.sol, KHÔNG đổi thứ tự. */
export const CHAIN_ACTIONS = Object.freeze([
  'Create',
  'Accept',
  'Feedback',
  'Submit',
  'Rework',
  'Complete',
  'Cancel',
]);
/** Thứ tự enum Role trong TaskLedger.sol. */
export const CHAIN_ROLES = Object.freeze(['None', 'Leader', 'Staff']);

export const SECURITY_MODE = Object.freeze({ SECURE: 'SECURE', VULNERABLE: 'VULNERABLE' });

export const LIMITS = Object.freeze({
  MEMBERS_MIN: 1,
  MEMBERS_MAX: 10,
  TITLE_MIN: 5,
  TITLE_MAX: 150,
  DESC_MIN: 10,
  DESC_MAX: 5000,
  REPORT_MIN: 10,
  REPORT_MAX: 10000,
  NOTE_MAX: 300,
  REASON_MIN: 10,
  REASON_MAX: 1000,
  FILES_MAX: 5,
  FILE_BYTES_MAX: 10 * 1024 * 1024,
  FILE_EXT: ['pdf', 'docx', 'xlsx', 'png', 'jpg', 'zip'],
  CHAT_TEXT_MAX: 2000,
  WS_FRAME_MAX: 16 * 1024,
  LOGIN_FAIL_LOCK: 5,
  LOCK_MINUTES: 15,
  LOCKS_BEFORE_PERMANENT: 3,
});

export const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const isUuidV4 = s => typeof s === 'string' && UUID_V4.test(s);
