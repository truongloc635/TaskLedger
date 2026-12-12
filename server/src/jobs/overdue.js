// Job báo QUÁ HẠN: chạy mỗi 5 phút (gói M05-R11, BR-03).
//
// BR-03: quá hạn chót CHỈ sinh nhãn "Quá hạn" và gửi thông báo cho Lãnh đạo và các thành viên.
// Trạng thái KHÔNG tự đổi: job này không bao giờ hủy hay đóng nhiệm vụ. Lý do: mọi lần đổi trạng
// thái phải là hành động của MỘT NGƯỜI cụ thể, ghi tên người đó vào nhật ký task_events (BR-09).
// Server tự hủy thì nhật ký có dòng "không ai làm". Quyết định hủy hay gia hạn thuộc về Lãnh đạo.
//
// Mỗi nhiệm vụ chỉ được báo MỘT lần, nhờ cờ overdue_notified trong bảng tasks.
import { findOverdueTasks, claimOverdueNotification, findTaskForPolicy } from '../db/tasks.js';
import { integrations } from '../integrations/index.js';

export const OVERDUE_CHECK_INTERVAL_MS = 5 * 60 * 1000; // 5 phút

/**
 * Một lượt kiểm tra. Tách khỏi phần hẹn giờ để test gọi thẳng, không phải chờ 5 phút.
 * @returns {Promise<number>} số nhiệm vụ đã báo trong lượt này
 */
export async function runOverdueCheck() {
  const overdueTasks = await findOverdueTasks();
  let notifiedCount = 0;

  for (const { id: taskId } of overdueTasks) {
    // Giành cờ TRƯỚC, báo SAU. Đổi lại thứ tự (báo rồi mới đặt cờ) thì hai lượt chạy chồng nhau sẽ
    // cùng báo. Cái giá: lỡ gửi thông báo lỗi thì nhiệm vụ này không được báo lại. Chấp nhận được,
    // vì nhãn "Quá hạn" trên giao diện vẫn hiện theo deadline, thông báo chỉ là phần nhắc thêm.
    if (!(await claimOverdueNotification(taskId))) continue;

    const task = await findTaskForPolicy(taskId);
    const recipientIds = [task.leader_id, ...task.memberIds];
    for (const recipientId of recipientIds) {
      // Chỉ gửi mã nhiệm vụ, không gửi nội dung (kể cả bản mã).
      await integrations.notifyUser(recipientId, { type: 'notify', kind: 'OVERDUE', taskId });
    }
    notifiedCount++;
  }
  return notifiedCount;
}

/**
 * Bật job chạy định kỳ. Trả về hàm dừng job.
 * - Không cho hai lượt chạy chồng nhau trong cùng server: lượt trước chưa xong (database chậm) thì
 *   bỏ qua lượt này. Lớp chặn thứ hai cho trường hợp nhiều server là claimOverdueNotification.
 * - Lỗi trong một lượt chỉ ghi log, không làm sập server; 5 phút sau thử lại.
 * - unref(): bộ hẹn giờ không giữ tiến trình Node sống, tắt server là tắt luôn, không bị treo.
 */
export function startOverdueJob() {
  let isRunning = false;

  const timer = setInterval(async () => {
    if (isRunning) return;
    isRunning = true;
    try {
      await runOverdueCheck();
    } catch (error) {
      console.error('Job báo quá hạn lỗi, sẽ thử lại ở lượt sau:', error);
    } finally {
      isRunning = false;
    }
  }, OVERDUE_CHECK_INTERVAL_MS);
  timer.unref();

  return () => clearInterval(timer);
}
