// Use case báo QUÁ HẠN (gói M05-R11, BR-03). Phần hẹn giờ 5 phút ở present/jobs/overdue.js.
//
// BR-03: quá hạn chót CHỈ sinh nhãn "Quá hạn" và gửi thông báo cho Lãnh đạo và các thành viên.
// Trạng thái KHÔNG tự đổi: job này không bao giờ hủy hay đóng nhiệm vụ. Lý do: mọi lần đổi trạng
// thái phải là hành động của MỘT NGƯỜI cụ thể, ghi tên người đó vào nhật ký task_events (BR-09).
// Server tự hủy thì nhật ký có dòng "không ai làm". Quyết định hủy hay gia hạn thuộc về Lãnh đạo.
//
// Mỗi nhiệm vụ chỉ được báo MỘT lần, nhờ cờ overdue_notified trong bảng tasks.
import { overdueRecipients } from '../domain/taskRules.js';

/**
 * @param {object} deps
 * @param {import('./port/ports.js').TaskRepository} deps.tasks
 * @param {import('./port/ports.js').Realtime} deps.realtime
 */
export function makeOverdueService({ tasks, realtime }) {
  /**
   * Một lượt kiểm tra. Tách khỏi phần hẹn giờ (present/jobs/overdue.js) để test gọi thẳng, không phải
   * chờ 5 phút.
   * @returns {Promise<number>} số nhiệm vụ đã báo trong lượt này
   */
  async function runOverdueCheck() {
    const overdueTasks = await tasks.findOverdueTasks();
    let notifiedCount = 0;

    for (const { id: taskId } of overdueTasks) {
      // Giành cờ TRƯỚC, báo SAU. Đổi lại thứ tự (báo rồi mới đặt cờ) thì hai lượt chạy chồng nhau sẽ
      // cùng báo. Cái giá: lỡ gửi thông báo lỗi thì nhiệm vụ này không được báo lại. Chấp nhận được,
      // vì nhãn "Quá hạn" trên giao diện vẫn hiện theo deadline, thông báo chỉ là phần nhắc thêm.
      if (!(await tasks.claimOverdueNotification(taskId))) continue;

      const task = await tasks.findTaskForPolicy(taskId);
      for (const recipientId of overdueRecipients(task)) {
        // Chỉ gửi mã nhiệm vụ, không gửi nội dung (kể cả bản mã).
        await realtime.notifyUser(recipientId, { type: 'notify', kind: 'OVERDUE', taskId });
      }
      notifiedCount++;
    }
    return notifiedCount;
  }

  return { runOverdueCheck };
}
