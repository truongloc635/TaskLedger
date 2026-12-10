// Listener: server tự nghe sự kiện TaskEvent trên chain rồi cập nhật database (M04-R06).
//
// Vì sao cần, khi đã có confirm-tx: người dùng ký giao dịch xong rồi đóng tab (hoặc mất mạng) trước
// khi trình duyệt kịp gửi txHash về. Giao dịch ĐÃ nằm trên chain, nhưng không ai báo cho server, nên
// database kẹt ở trạng thái cũ. Listener đọc thẳng từ node nên không phụ thuộc trình duyệt.
//
// confirm-tx và listener thường nhận CÙNG một sự kiện gần như cùng lúc. Không sao: applyChainEvent
// khóa dòng nhiệm vụ rồi tra bảng chain_events (khóa chính tx_hash), nên bên tới sau nhận DUPLICATE,
// trạng thái chỉ đổi một lần (tiêu chí nghiệm thu 2).
//
// Cách nghe: tự đọc định kỳ (polling) bằng queryFilter thay vì contract.on():
//   - mỗi vòng đọc mọi sự kiện từ block chưa xử lý tới block mới nhất, xử lý LẦN LƯỢT theo đúng thứ tự
//     trên chain (Create phải áp dụng trước Accept của cùng nhiệm vụ);
//   - lỗi một vòng (node tạm tắt) thì vòng sau đọc lại đúng đoạn đó, không mất sự kiện nào;
//   - dễ test: gọi pollOnce() là chạy đúng một vòng.
import { contract, provider } from './provider.js';
import { decodeTaskEvent, isExpectedDataHash } from './verifier.js';
import { findExpectedDataHash } from './expectedDataHash.js';
import { findTaskByFormHash, findTaskByChainTaskId } from '../db/tasks.js';
import { findUserIdByWallet } from '../db/users.js';
import { applyChainEvent } from '../tasks/applyChainEvent.js';

export const LISTENER_INTERVAL_MS = 2_000;

/**
 * Tìm nhiệm vụ trong database mà sự kiện này nói tới, và kiểm sự kiện có khớp dữ liệu đã lưu không.
 * Trả { task } nếu hợp lệ, hoặc { skipReason } nếu phải bỏ qua.
 *
 * Kiểm giống confirm-tx (cùng findExpectedDataHash), chỉ khác: không có "người gọi", nên với Create
 * phải tự kiểm người ký đúng là Lãnh đạo đã tạo nhiệm vụ trong database. Các hành động sau Create thì
 * contract đã kiểm người ký là leader, submitter, thành viên của chính nhiệm vụ đó (M03), và những ví
 * đó là ví server đã ghi lúc tạo, nên không cần kiểm lại.
 */
export async function matchEventToTask(chainEvent) {
  const task =
    chainEvent.action === 'Create'
      ? await findTaskByFormHash(chainEvent.dataHash)
      : await findTaskByChainTaskId(chainEvent.taskId);
  // Không có trong database: nhiệm vụ tạo thẳng trên chain không qua server (không có bản mã nào để
  // hiển thị), hoặc nhiệm vụ PENDING_CHAIN đã bị job dọn dẹp xóa. Bỏ qua, không có gì để cập nhật.
  if (!task) return { skipReason: 'TASK_NOT_IN_DATABASE' };

  if (chainEvent.action === 'Create' && task.leader_wallet?.toLowerCase() !== chainEvent.actor) {
    // Ai đó lấy được formHash rồi tự tạo nhiệm vụ trên chain bằng ví khác. Không gắn vào nhiệm vụ thật.
    return { skipReason: 'ACTOR_MISMATCH' };
  }

  const signerUserId = await findUserIdByWallet(chainEvent.actor);
  const expectedDataHash = await findExpectedDataHash(task, chainEvent.action, signerUserId);
  if (!isExpectedDataHash(chainEvent.dataHash, expectedDataHash)) return { skipReason: 'HASH_MISMATCH' };

  return { task };
}

/**
 * Áp dụng MỘT sự kiện. Lỗi chỉ ghi log, không ném ra: một sự kiện sai (ví dụ chatDigest lệch) không
 * được làm kẹt cả listener, các sự kiện sau vẫn phải được xử lý.
 * @returns {Promise<{ applied: boolean, reason?: string }>}
 */
export async function handleChainEvent(chainEvent) {
  try {
    const { task, skipReason } = await matchEventToTask(chainEvent);
    if (skipReason) {
      console.warn(`listener: bỏ qua ${chainEvent.action} ${chainEvent.txHash}: ${skipReason}`);
      return { applied: false, reason: skipReason };
    }
    return await applyChainEvent(task, chainEvent);
  } catch (applyError) {
    console.error(
      `listener: không áp dụng được ${chainEvent.action} ${chainEvent.txHash}:`,
      applyError.code || applyError,
    );
    return { applied: false, reason: applyError.code || 'ERROR' };
  }
}

/**
 * Đọc mọi TaskEvent trong đoạn block [fromBlock, toBlock] của contract hệ thống, theo đúng thứ tự trên
 * chain. queryFilter trên đối tượng contract chỉ trả log của ĐÚNG địa chỉ contract này.
 */
export async function readTaskEvents(fromBlock, toBlock) {
  const eventLogs = await contract.queryFilter(contract.filters.TaskEvent(), fromBlock, toBlock);
  return eventLogs.map(eventLog =>
    decodeTaskEvent(eventLog, { txHash: eventLog.transactionHash, blockNumber: eventLog.blockNumber }),
  );
}

/**
 * Tạo một listener. Bắt đầu nghe từ block SAU startBlock; mọi sự kiện cũ hơn là việc của reconcile
 * (chạy một lần lúc khởi động, GĐ6).
 */
export function createListener({ startBlock, intervalMs = LISTENER_INTERVAL_MS }) {
  let lastProcessedBlock = startBlock;
  let timer = null;
  let isPolling = false;

  /** Một vòng: đọc từ block chưa xử lý tới block mới nhất, áp dụng lần lượt. */
  async function pollOnce() {
    // Vòng trước chưa xong (node chậm) thì bỏ vòng này, tránh hai vòng xử lý cùng một đoạn block.
    if (isPolling) return;
    isPolling = true;
    try {
      const latestBlock = await provider.getBlockNumber();
      if (latestBlock <= lastProcessedBlock) return;
      const chainEvents = await readTaskEvents(lastProcessedBlock + 1, latestBlock);
      for (const chainEvent of chainEvents) await handleChainEvent(chainEvent);
      // Chỉ ghi nhận "đã xử lý" SAU khi xong cả đoạn. Lỗi đọc node giữa chừng thì vòng sau đọc lại.
      lastProcessedBlock = latestBlock;
    } catch (pollError) {
      console.error(
        'listener: không đọc được blockchain, sẽ thử lại:',
        pollError.shortMessage || pollError.message,
      );
    } finally {
      isPolling = false;
    }
  }

  return {
    pollOnce,
    start() {
      timer = setInterval(pollOnce, intervalMs);
      // unref: listener không giữ tiến trình sống một mình (test, script thoát được bình thường).
      timer.unref();
    },
    stop() {
      clearInterval(timer);
    },
    get lastProcessedBlock() {
      return lastProcessedBlock;
    },
  };
}
