// Truy vấn bảng messages: tin chat ĐÃ MÃ HÓA (gói M08, mục 7.4).
// Server chỉ lưu bản mã ct, iv cùng ts và nonce (hai thứ nằm trong AAD), không bao giờ có nội dung gốc.
import { query } from './pool.js';

/**
 * Lưu một tin. id do CLIENT sinh (UUID v4) và là khóa chính: client gửi lại cùng một tin (mạng chập
 * chờn, bấm gửi 2 lần) thì database báo trùng khóa, tin không bị lưu 2 lần.
 * sender_id là người gửi THẬT, lấy từ ctx của kết nối, không lấy từ frame.
 */
export function insertMessage({ id, taskId, senderId, ts, nonce, ct, iv }) {
  return query(
    "INSERT INTO messages (id, task_id, sender_id, ts, nonce, ct, iv, kind) VALUES (?, ?, ?, ?, ?, ?, ?, 'USER')",
    [id, taskId, senderId, ts, nonce, ct, iv],
  );
}
