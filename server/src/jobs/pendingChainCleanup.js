// Job dọn nhiệm vụ PENDING_CHAIN quá 15 phút: chạy mỗi phút (M04-R08).
//
// PENDING_CHAIN là nhiệm vụ Lãnh đạo đã gửi bản mã lên server nhưng chưa ký giao dịch createTask (bấm
// "Từ chối" trong hộp thoại ký, đóng tab, hết tiền gas...). Nhiệm vụ đó chưa tồn tại trên chain nên chưa có
// hiệu lực, Nhân viên cũng không thấy. Để mãi thì database và thư mục upload đầy dần bản mã rác.
//
// 15 phút là đủ để ký một giao dịch kể cả khi mạng chậm; quá thời gian đó coi như bỏ.
import { unlink } from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import { withTransaction } from '../db/pool.js';
import {
  findStalePendingTaskIds,
  lockStalePendingTask,
  findTaskAttachmentStorageKeys,
  deleteTask,
} from '../db/tasks.js';

export const PENDING_CHAIN_MAX_MINUTES = 15;
export const PENDING_CLEANUP_INTERVAL_MS = 60 * 1000; // 1 phút

/** Xóa một file đính kèm trên đĩa. File đã không còn (lần chạy trước xóa dở) thì coi như xong. */
async function removeStoredFile(storageKey) {
  try {
    await unlink(path.join(config.uploadDir, storageKey));
  } catch (unlinkError) {
    if (unlinkError.code !== 'ENOENT') throw unlinkError;
  }
}

/**
 * Một lượt dọn. Tách khỏi phần hẹn giờ để test gọi thẳng.
 * @returns {Promise<number>} số nhiệm vụ đã xóa
 */
export async function runPendingChainCleanup() {
  let deletedCount = 0;
  for (const taskId of await findStalePendingTaskIds(PENDING_CHAIN_MAX_MINUTES)) {
    const wasDeleted = await withTransaction(async connection => {
      // Khóa rồi kiểm lại: giao dịch Create vừa được xác nhận thì nhiệm vụ đã thành ASSIGNED, không xóa.
      const isStillStale = await lockStalePendingTask(connection, {
        taskId,
        minutes: PENDING_CHAIN_MAX_MINUTES,
      });
      if (!isStillStale) return false;

      // XÓA FILE TRƯỚC, rồi mới xóa dòng trong database (M04-R08). Làm ngược lại mà xóa file bị lỗi thì
      // dòng attachments đã mất, không còn gì ghi lại tên file: file rác nằm trên đĩa mãi mãi. Theo thứ
      // tự này, lỡ xóa database lỗi thì dòng vẫn còn, lượt sau thử lại (file đã mất thì bỏ qua ENOENT).
      for (const storageKey of await findTaskAttachmentStorageKeys(connection, taskId)) {
        await removeStoredFile(storageKey);
      }
      await deleteTask(connection, taskId);
      return true;
    });
    if (wasDeleted) {
      deletedCount += 1;
      console.log(
        `Dọn nhiệm vụ ${taskId}: quá ${PENDING_CHAIN_MAX_MINUTES} phút chưa được blockchain xác nhận`,
      );
    }
  }
  return deletedCount;
}

/** Bật job chạy mỗi phút, cùng kiểu với job quá hạn của M05. Trả về hàm dừng job. */
export function startPendingChainCleanupJob() {
  let isRunning = false;

  const timer = setInterval(async () => {
    if (isRunning) return; // lượt trước chưa xong thì bỏ lượt này
    isRunning = true;
    try {
      await runPendingChainCleanup();
    } catch (cleanupError) {
      console.error('Job dọn nhiệm vụ PENDING_CHAIN lỗi, sẽ thử lại ở lượt sau:', cleanupError);
    } finally {
      isRunning = false;
    }
  }, PENDING_CLEANUP_INTERVAL_MS);
  timer.unref(); // không giữ tiến trình sống một mình

  return () => clearInterval(timer);
}
