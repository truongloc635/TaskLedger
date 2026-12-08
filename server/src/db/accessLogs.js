// Truy vấn bảng access_logs (M02-R14). CHỈ INSERT và SELECT: tài khoản MySQL của ứng dụng không có
// quyền UPDATE hay DELETE trên bảng này (mục 7.6), event của MySQL tự xóa bản ghi sau 90 ngày.
import { query } from './pool.js';

// Đúng ENUM của cột event trong 01_schema.sql
export const ACCESS_EVENTS = Object.freeze([
  'LOGIN_SUCCESS',
  'LOGIN_FAIL',
  'TOTP_FAIL',
  'ACCOUNT_LOCKED',
  'ACCOUNT_PERM_LOCKED',
  'LOGOUT',
  'PASSWORD_CHANGED',
  'WALLET_LINKED',
  'TASK_OPENED',
  'SUBMISSION_OPENED',
  'ADMIN_USER_CHANGED',
  'ADMIN_UNLOCK',
  'DEMO_MODE_CHANGED',
]);

export async function insertAccessLog({ userId, username, event, target, ip, userAgent }) {
  await query(
    'INSERT INTO access_logs (user_id, username, event, target, ip, user_agent) VALUES (?, ?, ?, ?, ?, ?)',
    [userId, username, event, target, ip, userAgent],
  );
}
