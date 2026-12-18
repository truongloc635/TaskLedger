// Job NEO ĐỊNH KỲ (A GĐ3): cứ LEDGER_ANCHOR_INTERVAL_MINUTES phút (mặc định 10) neo đầu chuỗi lên chain
// nếu có dòng nhật ký mới. Lớp present chỉ lo HẸN GIỜ; việc neo nằm ở ledgerService.anchorNow (test gọi
// thẳng hàm đó). Giống job báo quá hạn của phần nhiệm vụ.
//
// - Chain tắt thì lượt đó chỉ ghi một dòng log, không làm sập server; lượt sau thử lại.
// - Hai lượt không chồng nhau: anchorNow tự gộp lời gọi đang chạy (xem ledgerService.js).
// - unref(): bộ hẹn giờ không giữ tiến trình Node sống.
import { config } from '../../../platform/config.js';
import { ledgerService } from '../../wiring.js';

/** Bật job. Trả về hàm dừng job (hoặc hàm rỗng nếu job bị tắt bằng 0 phút). */
export function startAnchorJob(intervalMinutes = config.ledger.anchorIntervalMinutes) {
  if (!(intervalMinutes > 0)) return () => {};

  const timer = setInterval(
    async () => {
      try {
        const result = await ledgerService.anchorNow();
        if (result.anchored) console.log(`[ledger] ${result.message}`);
      } catch (error) {
        console.error(
          `[ledger] Lượt neo định kỳ lỗi, sẽ thử lại sau ${intervalMinutes} phút: ${error.message}`,
        );
      }
    },
    intervalMinutes * 60 * 1000,
  );
  timer.unref();

  return () => clearInterval(timer);
}
