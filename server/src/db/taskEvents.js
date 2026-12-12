// Truy vấn bảng task_events: NHẬT KÝ mọi hành động trên nhiệm vụ (T1 đến T7).
//
// Bảng này thay cho blockchain của bản phi tập trung. Trước đây "lịch sử nhiệm vụ" nằm trên chain
// (sự kiện TaskEvent); giờ nằm ở đây, cùng các cột: nhiệm vụ nào, hành động gì, ai làm, hash dữ
// liệu, lúc nào.
//
// File này CHỈ có INSERT và SELECT, cố ý không có UPDATE hay DELETE: nhật ký chỉ được ghi thêm, không
// được sửa. Database chặn thêm một lớp: tài khoản ứng dụng chỉ có quyền SELECT, INSERT trên bảng này
// (02_app_user.sql), nên kể cả code có lỗi hay server bị chiếm cũng không sửa được dòng cũ.
import { query } from './pool.js';

/**
 * Ghi một dòng nhật ký. Nhận `connection` vì PHẢI chạy trong cùng transaction với việc đổi trạng thái:
 * hoặc cả hai cùng được ghi, hoặc không gì cả. Không thể có chuyện trạng thái đã đổi mà nhật ký
 * thiếu dòng (hay ngược lại).
 */
export async function insertTaskEvent(connection, { taskId, action, actorId, dataHash }) {
  await connection.execute(
    'INSERT INTO task_events (task_id, action, actor_id, data_hash) VALUES (?, ?, ?, ?)',
    [taskId, action, actorId, dataHash],
  );
}

/**
 * Lịch sử của một nhiệm vụ, cũ trước mới sau, kèm tên người làm.
 * LEFT JOIN: tài khoản đã bị xóa thì vẫn giữ dòng nhật ký (tên là null), không làm mất lịch sử.
 */
export function listTaskEvents(taskId) {
  return query(
    `SELECT task_events.id, task_events.action, task_events.actor_id, users.display_name AS actor_name,
            task_events.data_hash, task_events.created_at
     FROM task_events LEFT JOIN users ON users.id = task_events.actor_id
     WHERE task_events.task_id = ?
     ORDER BY task_events.id`,
    [taskId],
  );
}
