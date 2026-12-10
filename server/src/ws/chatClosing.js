// Dấu vân tay chat và xóa chat khi nhiệm vụ kết thúc (gói M08-R09, R10, mục 9.5, BR-06).
// M05 gọi hai hàm này qua server/src/integrations/index.js:
//   1. GET /tasks/:id/chat-digest  -> computeChatDigest: khóa phòng, tính dấu vân tay.
//   2. Lãnh đạo ký complete/cancel với dấu vân tay đó trên blockchain.
//   3. applyChainEvent (Complete/Cancel) -> purgeChat: xóa chat trong CÙNG transaction đóng nhiệm vụ.
import { computeChatDigest as computeDigestFromMessages } from '@taskledger/shared';
import { findMessagesForDigest, deleteTaskMessages } from '../db/messages.js';
import { lockRoom, closeRoom } from './rooms.js';

/**
 * Khóa phòng rồi tính chatDigest theo công thức mục 8 (shared/taskHashes.js, trình duyệt dùng chung).
 * KHÓA TRƯỚC, TÍNH SAU: tính trước thì tin gửi trong lúc tính không có trong dấu vân tay.
 * @returns {Promise<{ chatDigest: string, chatCount: number }>}
 */
export async function computeChatDigest(taskId) {
  lockRoom(taskId);
  const messages = await findMessagesForDigest(taskId);
  return { chatDigest: await computeDigestFromMessages(messages), chatCount: messages.length };
}

/**
 * Xóa VĨNH VIỄN chat của nhiệm vụ bằng connection của transaction do applyChainEvent (M05) truyền vào.
 * chat.purged chỉ phát SAU KHI COMMIT (connection.afterCommit, xem db/pool.js): phát sớm mà sau đó
 * transaction rollback thì giao diện đã xóa khung chat trong khi tin vẫn còn. Rollback thì phòng vẫn
 * khóa và tự mở lại sau 2 phút (mục 9.5).
 */
export async function purgeChat(connection, taskId) {
  if (typeof connection?.afterCommit !== 'function') {
    // Gọi ngoài withTransaction là lỗi lập trình: báo ngay, không âm thầm xóa chat không có transaction
    throw new Error('purgeChat phải chạy trong withTransaction');
  }
  await deleteTaskMessages(connection, taskId);
  connection.afterCommit(() => closeRoom(taskId));
}
