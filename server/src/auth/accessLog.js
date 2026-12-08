// Ghi nhật ký truy cập (M02-R14, mục 10.3). Dùng chung cho mọi gói:
//
//   import { logAccess } from '../auth/index.js';
//   await logAccess('TASK_OPENED', { userId: req.user.id, username: req.user.username, targetId: task.id }, req);
//
// Ghi ĐỒNG BỘ: gọi bằng await trước khi trả response. Nếu không ghi được (DB lỗi) thì request lỗi
// 500, không có chuyện thao tác thành công mà không để lại dấu vết.
//
// KHÔNG BAO GIỜ đưa mật khẩu, token, cookie, mã 2FA hay nội dung mật vào bất kỳ trường nào.
// targetId chỉ là mã đối tượng (id nhiệm vụ, id người bị sửa) hoặc mã lý do cố định trong code.
import { ACCESS_EVENTS, insertAccessLog } from '../db/accessLogs.js';

const clip = (s, max) => (typeof s === 'string' && s ? s.slice(0, max) : null);

export async function logAccess(event, { userId = null, username, targetId = null } = {}, req) {
  if (!ACCESS_EVENTS.includes(event)) throw new Error(`Sự kiện nhật ký không hợp lệ: ${event}`);
  await insertAccessLog({
    userId,
    // username NOT NULL: lần đăng nhập với tên không tồn tại vẫn ghi lại tên đã gõ (cắt 64 ký tự)
    username: clip(username, 64) ?? '',
    event,
    target: targetId == null ? null : clip(String(targetId), 200),
    ip: clip(req?.ip, 45) ?? 'unknown',
    userAgent: clip(req?.get?.('user-agent'), 255),
  });
}
