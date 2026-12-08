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

export const LOG_PAGE_SIZE = 50;

/** Lọc theo userId, event, khoảng thời gian [from, to); mới nhất trước; 50 dòng mỗi trang. */
export async function listAccessLogs({ userId = null, event = null, from = null, to = null, page = 1 }) {
  const where =
    'WHERE (? IS NULL OR user_id = ?) AND (? IS NULL OR event = ?) AND (? IS NULL OR created_at >= ?) AND (? IS NULL OR created_at < ?)';
  const params = [userId, userId, event, event, from, from, to, to];
  const [rows, [{ total }]] = await Promise.all([
    query(
      'SELECT id, user_id, username, event, target, ip, user_agent, created_at FROM access_logs ' +
        where +
        ' ORDER BY id DESC LIMIT ? OFFSET ?',
      [...params, String(LOG_PAGE_SIZE), String((page - 1) * LOG_PAGE_SIZE)],
    ),
    query('SELECT COUNT(*) AS total FROM access_logs ' + where, params),
  ]);
  return {
    total: Number(total),
    items: rows.map(r => ({
      id: Number(r.id),
      userId: r.user_id,
      username: r.username,
      event: r.event,
      target: r.target,
      ip: r.ip,
      userAgent: r.user_agent,
      createdAt: r.created_at,
    })),
  };
}
