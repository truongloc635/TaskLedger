// Truy vấn bảng messages: tin chat ĐÃ MÃ HÓA (gói M08, mục 7.4).
// Server chỉ lưu bản mã ct, iv cùng ts và nonce (hai thứ nằm trong AAD), không bao giờ có nội dung gốc.
import { query } from '../../../platform/pool.js';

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

/**
 * Thời điểm tạo của tin làm con trỏ, CHỈ khi tin đó thuộc đúng nhiệm vụ đang xem. Tin của nhiệm vụ
 * khác thì trả null: không cho dùng id tin của phòng khác để dò xem tin đó có tồn tại không.
 */
export async function findMessageCursor(taskId, messageId) {
  const rows = await query('SELECT id, created_at FROM messages WHERE id = ? AND task_id = ?', [
    messageId,
    taskId,
  ]);
  return rows[0] || null;
}

/**
 * Một trang lịch sử chat: tối đa pageSize tin, MỚI NHẤT trước, cũ hơn con trỏ (nếu có).
 *
 * Phân trang bằng CON TRỎ (before = id tin cũ nhất client đang có) thay vì OFFSET:
 *   - OFFSET sai khi có tin mới: đang xem trang 2 mà có 3 tin mới đến thì mọi tin dời xuống 3 chỗ,
 *     trang 3 lặp lại 3 tin đã thấy. Con trỏ bám vào một tin cụ thể nên không bị dời.
 *   - OFFSET 5000 bắt MySQL đọc rồi bỏ 5000 dòng; con trỏ đi thẳng tới đúng chỗ nhờ chỉ mục.
 *
 * Thứ tự là (created_at, id), đúng thứ tự chỉ mục idx_messages_task_time (task_id, created_at, id).
 * Cần thêm id vì hai tin có thể cùng created_at tới mili giây: chỉ so created_at thì có tin bị bỏ sót.
 * "Cũ hơn con trỏ" = created_at nhỏ hơn, HOẶC created_at bằng mà id nhỏ hơn.
 *
 * Lấy dư 1 tin (pageSize + 1) để biết còn tin cũ hơn không (hasMore) mà khỏi chạy thêm câu COUNT.
 */
export async function findMessagePage(taskId, { cursor, pageSize }) {
  // Không JOIN bảng users (thuộc phần identity): tên người gửi do chatService hỏi danh bạ rồi gắn vào.
  const columns =
    'SELECT messages.id, messages.task_id, messages.sender_id, messages.ts, messages.nonce, messages.ct, messages.iv, messages.kind, messages.created_at FROM messages WHERE messages.task_id = ?';
  const order = ' ORDER BY messages.created_at DESC, messages.id DESC LIMIT ?';
  // mysql2 execute: LIMIT phải truyền dạng chuỗi (như M05)
  const rows = cursor
    ? await query(
        columns + ' AND (messages.created_at < ? OR (messages.created_at = ? AND messages.id < ?))' + order,
        [taskId, cursor.created_at, cursor.created_at, cursor.id, String(pageSize + 1)],
      )
    : await query(columns + order, [taskId, String(pageSize + 1)]);

  return { rows: rows.slice(0, pageSize), hasMore: rows.length > pageSize };
}

/**
 * Mọi tin của nhiệm vụ để tính chatDigest: chỉ ct, iv, xếp theo created_at rồi id, đúng thứ tự mục 8
 * và đúng chỉ mục idx_messages_task_time.
 */
export function findMessagesForDigest(taskId) {
  return query('SELECT ct, iv FROM messages WHERE task_id = ? ORDER BY created_at, id', [taskId]);
}

/**
 * Xóa VĨNH VIỄN mọi tin của nhiệm vụ (BR-06). Nhận connection của transaction đang mở (không dùng
 * pool), để việc xóa cùng số phận với việc đóng nhiệm vụ: đóng lỗi thì ROLLBACK, chat còn nguyên.
 */
export async function deleteTaskMessages(connection, taskId) {
  const [result] = await connection.execute('DELETE FROM messages WHERE task_id = ?', [taskId]);
  return result.affectedRows;
}
