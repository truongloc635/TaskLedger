// Repository của bảng access_logs (M02-R14). CHỈ INSERT và SELECT: tài khoản MySQL của ứng dụng không có
// quyền UPDATE hay DELETE trên bảng này (mục 7.6), event của MySQL tự xóa bản ghi sau 90 ngày.
import { query } from '../../../platform/pool.js';

// Đúng ENUM của cột event trong 01_schema.sql
export const ACCESS_EVENTS = Object.freeze([
  'LOGIN_SUCCESS',
  'LOGIN_FAIL',
  'TOTP_FAIL',
  'ACCOUNT_LOCKED',
  'ACCOUNT_PERM_LOCKED',
  'LOGOUT',
  'PASSWORD_CHANGED',
  'TASK_OPENED',
  'SUBMISSION_OPENED',
  'ADMIN_USER_CHANGED',
  'ADMIN_UNLOCK',
  'DEMO_MODE_CHANGED',
]);

const clip = (text, maxLength) => (typeof text === 'string' && text ? text.slice(0, maxLength) : null);

/**
 * Ghi một dòng nhật ký truy cập (M02-R14, mục 10.3). Cài đặt của port AccessLog.
 *
 * Ghi ĐỒNG BỘ: nơi gọi phải await trước khi trả response. Nếu không ghi được (DB lỗi) thì request lỗi
 * 500, không có chuyện thao tác thành công mà không để lại dấu vết.
 *
 * KHÔNG BAO GIỜ đưa mật khẩu, token, cookie, mã 2FA hay nội dung mật vào bất kỳ trường nào.
 * targetId chỉ là mã đối tượng (id nhiệm vụ, id người bị sửa) hoặc mã lý do cố định trong code.
 *
 * @param event  một giá trị của ACCESS_EVENTS
 * @param who    { userId, username, targetId }
 * @param client { ip, userAgent } của request (present lấy từ req: xem present/http/client.js)
 */
export async function recordAccess(event, { userId = null, username, targetId = null } = {}, client = {}) {
  if (!ACCESS_EVENTS.includes(event)) throw new Error(`Sự kiện nhật ký không hợp lệ: ${event}`);
  // Cắt theo độ dài cột để câu INSERT không lỗi vì dữ liệu quá dài
  await query(
    'INSERT INTO access_logs (user_id, username, event, target, ip, user_agent) VALUES (?, ?, ?, ?, ?, ?)',
    [
      userId,
      // username NOT NULL: lần đăng nhập với tên không tồn tại vẫn ghi lại tên đã gõ (cắt 64 ký tự)
      clip(username, 64) ?? '',
      event,
      targetId == null ? null : clip(String(targetId), 200),
      clip(client.ip, 45) ?? 'unknown',
      clip(client.userAgent, 255),
    ],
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
