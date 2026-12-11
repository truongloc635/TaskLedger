// verifyTx: xác minh một giao dịch người dùng báo về là THẬT và ĐÚNG như server chờ (M04-R04).
//
// Vì sao không tin luôn txHash trình duyệt gửi: trình duyệt là phía người dùng kiểm soát. Kẻ gian có
// thể gửi txHash của:
//   - một giao dịch thất bại (revert) → contract chưa đổi gì;
//   - một contract KHÁC do chính họ deploy, phát sự kiện TaskEvent giống hệt → không có giá trị gì;
//   - giao dịch của NGƯỜI KHÁC (ví dụ lấy giao dịch nộp bài của đồng nghiệp để nhận công);
//   - giao dịch ghi một hash khác với bản mã đang lưu trên server.
// Mỗi trường hợp trên bị chặn bởi một bước kiểm bên dưới (tiêu chí nghiệm thu 1).
import { CHAIN_ACTIONS } from '@taskledger/shared';
import { httpError } from '../auth/index.js';
import { provider, contract } from './provider.js';

const TX_HASH_PATTERN = /^0x[0-9a-fA-F]{64}$/;
/** M04-R04: chờ receipt tối đa 10 giây. Node Hardhat đào ngay, mạng thật có thể chậm vài giây. */
export const RECEIPT_TIMEOUT_MS = 10_000;

const rejectTransaction = (code, message) => httpError(422, code, message);

/**
 * So một hash với giá trị kỳ vọng.
 *   null           → không kiểm ở đây (người gọi tự kiểm, ví dụ applyChainEvent kiểm chatDigest);
 *   'string'       → phải trùng đúng chuỗi này;
 *   ['a', 'b'...]  → phải là một trong các hash này (ví dụ các phản hồi đang chờ xác nhận).
 */
export function isExpectedDataHash(actualDataHash, expectedDataHash) {
  if (expectedDataHash === null || expectedDataHash === undefined) return true;
  const allowedHashes = Array.isArray(expectedDataHash) ? expectedDataHash : [expectedDataHash];
  return allowedHashes.some(allowedHash => allowedHash.toLowerCase() === actualDataHash.toLowerCase());
}

/**
 * Đổi một sự kiện TaskEvent đã giải mã (ethers parseLog) sang dạng applyChainEvent (M05) nhận.
 * Dùng chung cho verifyTx (đọc từ receipt) và listener (đọc từ queryFilter), để hai đường cho ra
 * đúng một dạng dữ liệu: cùng chữ thường, cùng kiểu số, cùng kiểu Date.
 */
export function decodeTaskEvent(parsedTaskEvent, { txHash, blockNumber }) {
  const eventArgs = parsedTaskEvent.args;
  return {
    txHash: txHash.toLowerCase(),
    taskId: Number(eventArgs.taskId),
    action: CHAIN_ACTIONS[Number(eventArgs.action)],
    actor: eventArgs.actor.toLowerCase(),
    dataHash: eventArgs.dataHash.toLowerCase(),
    block: blockNumber,
    // getValue('at'): args.at trùng tên hàm .at() có sẵn của mảng (xem test M03).
    at: new Date(Number(eventArgs.getValue('at')) * 1000),
  };
}

/**
 * @param {string} txHash
 * @param {{ action: string, actor: string, taskId?: number|null, dataHash?: string|string[]|null }} expected
 * @param {{ timeoutMs?: number }} [options] timeoutMs chỉ để test rút ngắn thời gian chờ.
 * @returns {Promise<{ txHash, taskId: number, action: string, actor: string, dataHash: string, block: number, at: Date }>}
 */
export async function verifyTx(txHash, expected, { timeoutMs = RECEIPT_TIMEOUT_MS } = {}) {
  if (typeof txHash !== 'string' || !TX_HASH_PATTERN.test(txHash)) {
    throw httpError(400, 'VALIDATION_ERROR', 'Mã giao dịch không hợp lệ.');
  }
  if (!contract)
    throw httpError(503, 'CHAIN_UNAVAILABLE', 'Chưa kết nối được blockchain, vui lòng thử lại sau.');

  // Bước 1: lấy receipt (biên nhận) của giao dịch, chờ tối đa 10 giây. Người dùng vừa bấm xác nhận
  // trong trình duyệt là trình duyệt báo về ngay, giao dịch có thể chưa kịp vào block.
  let receipt;
  try {
    receipt = await provider.waitForTransaction(txHash, 1, timeoutMs);
  } catch (waitError) {
    if (waitError.code !== 'TIMEOUT') throw httpError(503, 'CHAIN_UNAVAILABLE', 'Không đọc được blockchain.');
    receipt = null;
  }
  if (!receipt) throw rejectTransaction('TX_NOT_FOUND', 'Không tìm thấy giao dịch trên blockchain.');

  // Bước 2: giao dịch phải THÀNH CÔNG. Giao dịch revert vẫn có receipt (vẫn tốn phí, vẫn vào block)
  // nhưng status = 0 và contract không đổi gì.
  if (receipt.status !== 1) throw rejectTransaction('TX_FAILED', 'Giao dịch đã thất bại trên blockchain.');

  // Bước 3: chỉ đọc log phát ra từ ĐÚNG địa chỉ contract của hệ thống. Ai cũng deploy được một
  // contract phát sự kiện tên TaskEvent y hệt; khác địa chỉ là bỏ.
  const contractAddress = (await contract.getAddress()).toLowerCase();
  const taskEvents = receipt.logs
    .filter(log => log.address.toLowerCase() === contractAddress)
    .map(log => contract.interface.parseLog(log))
    .filter(parsedLog => parsedLog?.name === 'TaskEvent');

  // Bước 4: đúng MỘT sự kiện. Mỗi hàm của contract phát đúng một TaskEvent (M03-R05); không có là
  // gọi nhầm contract hoặc nhầm hàm, nhiều hơn một là giao dịch lạ không do giao diện tạo ra.
  if (taskEvents.length === 0) {
    throw rejectTransaction('NO_TASK_EVENT', 'Giao dịch không thuộc contract TaskLedger của hệ thống.');
  }
  if (taskEvents.length > 1)
    throw rejectTransaction('MULTIPLE_EVENTS', 'Giao dịch có nhiều hơn một sự kiện.');

  const chainEvent = decodeTaskEvent(taskEvents[0], {
    txHash: receipt.hash,
    blockNumber: receipt.blockNumber,
  });

  // Bước 5: sự kiện phải đúng cái server đang chờ.
  if (chainEvent.action !== expected.action) {
    throw rejectTransaction('ACTION_MISMATCH', 'Giao dịch không phải hành động đang xác nhận.');
  }
  // actor = ví đã ký giao dịch, do contract ghi từ msg.sender nên không giả được. Phải là ví của
  // người đang gọi API: chặn việc lấy giao dịch của người khác để nhận là của mình.
  if (chainEvent.actor !== expected.actor.toLowerCase()) {
    throw rejectTransaction('ACTOR_MISMATCH', 'Giao dịch không do ví của bạn ký.');
  }
  // Create chưa có số nhiệm vụ trên chain (chain cấp số ngay trong giao dịch này) nên bỏ qua.
  if (
    expected.taskId !== null &&
    expected.taskId !== undefined &&
    chainEvent.taskId !== Number(expected.taskId)
  ) {
    throw rejectTransaction('TASK_MISMATCH', 'Giao dịch không thuộc nhiệm vụ này.');
  }
  if (!isExpectedDataHash(chainEvent.dataHash, expected.dataHash)) {
    throw rejectTransaction('HASH_MISMATCH', 'Dấu vân tay trên blockchain không khớp dữ liệu đã lưu.');
  }
  return chainEvent;
}
