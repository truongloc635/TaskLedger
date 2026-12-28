// Job ĐÓNG GÓI BẢN SAO định kỳ (A GĐ1 bản sao): cứ REPLICA_INTERVAL_MINUTES phút (mặc định 10) đóng
// các dòng nhật ký mới thành gói và đưa lên IPFS. Lớp present chỉ lo HẸN GIỜ; việc đóng gói nằm ở
// replicaService.publishNow (test gọi thẳng hàm đó). Giống job neo của ledger.
//
// - IPFS tắt thì lượt đó chỉ ghi một dòng log, không làm sập server; lượt sau thử lại.
// - Gặp REPLICA_FORK (nhật ký đã gửi đi bị viết lại) hay REPLICA_LOG_BROKEN (chuỗi hash trong database
//   đứt) thì ghi log LỖI mỗi lượt cho tới khi có người xử lý.
// - Hai lượt không chồng nhau: publishNow tự gộp lời gọi đang chạy.
// - unref(): bộ hẹn giờ không giữ tiến trình Node sống.
import { config } from '../../../platform/config.js';
import { replicaService } from '../../wiring.js';

/** Bật job. Trả về hàm dừng job (hoặc hàm rỗng nếu job bị tắt bằng 0 phút). */
export function startReplicaJob(intervalMinutes = config.replica.intervalMinutes) {
  if (!(intervalMinutes > 0)) return () => {};

  const timer = setInterval(
    async () => {
      try {
        const result = await replicaService.publishNow();
        if (result.published) console.log(`[replica] ${result.message}`);
        const problem = result.published ? result.stoppedBy : result.reason === 'NOTHING_NEW' ? null : result;
        if (problem) console.error(`[replica] DỪNG ĐÓNG GÓI (${problem.reason}): ${problem.message}`);
        for (const file of result.fileProblems ?? []) {
          console.error(`[replica] File ${file.attachmentId} không đưa lên được (${file.status}).`);
        }
      } catch (error) {
        console.error(
          `[replica] Lượt đóng gói lỗi, sẽ thử lại sau ${intervalMinutes} phút: ${error.message}`,
        );
      }
    },
    intervalMinutes * 60 * 1000,
  );
  timer.unref();

  return () => clearInterval(timer);
}
