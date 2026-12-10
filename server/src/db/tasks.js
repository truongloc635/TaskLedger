// Truy vấn bảng tasks và task_members (gói M05-R01).
//
// Vì sao tách SQL ra khỏi route (GĐ1 viết SQL thẳng trong route):
//   - Route chỉ còn lo "luồng nghiệp vụ" (kiểm tra gì, theo thứ tự nào), đọc dễ hơn.
//   - Mọi câu SQL của một bảng nằm một chỗ: muốn kiểm tra "có câu nào ghép chuỗi không" (M05-R13)
//     hay đổi tên cột thì chỉ sửa ở đây.
//   - Các gói khác (M04, M08) cần đọc nhiệm vụ thì gọi hàm ở đây, không tự viết SQL lại.
//
// Quy tắc: CHỈ dùng dấu ? để truyền dữ liệu. Không bao giờ ghép giá trị người dùng vào câu SQL.
//
// Hàm có tham số `connection`: phải chạy TRONG một transaction (withTransaction ở pool.js truyền
// connection vào). Mọi lệnh trong cùng transaction phải đi qua CÙNG một connection; dùng query()
// bình thường thì lệnh đó chạy trên connection khác, nằm ngoài transaction, không được rollback.
import { query } from './pool.js';

/** Thêm một nhiệm vụ mới. Luôn ở trạng thái PENDING_CHAIN, chờ blockchain xác nhận (BR-09). */
export async function insertTask(connection, task) {
  await connection.execute(
    `INSERT INTO tasks (id, leader_id, submitter_id, classification, enc_title, enc_description,
                        form_hash, leader_key_wrap, deadline, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_CHAIN')`,
    [
      task.id,
      task.leaderId,
      task.submitterId,
      task.classification,
      JSON.stringify(task.encTitle), // cột kiểu JSON: truyền vào dạng chuỗi JSON
      JSON.stringify(task.encDescription),
      task.formHash,
      JSON.stringify(task.leaderKeyWrap),
      task.deadline, // đối tượng Date
    ],
  );
}

/** Thêm một thành viên vào nhiệm vụ, kèm khóa nhiệm vụ đã bọc riêng cho người đó. */
export async function insertTaskMember(connection, { taskId, userId, keyWrap }) {
  await connection.execute('INSERT INTO task_members (task_id, user_id, key_wrap) VALUES (?, ?, ?)', [
    taskId,
    userId,
    JSON.stringify(keyWrap),
  ]);
}

export async function findTaskById(taskId) {
  const taskRows = await query('SELECT * FROM tasks WHERE id = ?', [taskId]);
  return taskRows[0] || null;
}

export async function findTaskMembers(taskId) {
  return query('SELECT user_id, key_wrap FROM task_members WHERE task_id = ?', [taskId]);
}
