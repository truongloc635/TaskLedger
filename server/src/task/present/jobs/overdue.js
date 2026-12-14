// Job báo QUÁ HẠN chạy mỗi 5 phút (gói M05-R11, BR-03). Đây là lớp present: chỉ lo HẸN GIỜ; việc
// kiểm và báo nằm ở application/overdueService.js (runOverdueCheck), test gọi thẳng hàm đó.
import { overdueService } from '../../wiring.js';

export const OVERDUE_CHECK_INTERVAL_MS = 5 * 60 * 1000; // 5 phút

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
      await overdueService.runOverdueCheck();
    } catch (error) {
      console.error('Job báo quá hạn lỗi, sẽ thử lại ở lượt sau:', error);
    } finally {
      isRunning = false;
    }
  }, OVERDUE_CHECK_INTERVAL_MS);
  timer.unref();

  return () => clearInterval(timer);
}
