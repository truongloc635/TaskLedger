// Handler lịch sử chat (gói M08-R06).
import { WS_HISTORY_PAGE_SIZE } from '@taskledger/shared';
import { findMessageCursor, findMessagePage } from '../../db/messages.js';
import { isInRoom } from '../rooms.js';
import { sendJson, sendError } from '../connections.js';

/**
 * chat.history: trả tối đa 50 tin cũ hơn con trỏ before (bỏ trống là 50 tin mới nhất), kèm hasMore.
 *
 * - Phải đã join phòng, như chat.send: quyền đã kiểm lúc join. Không bắt điều kiện này thì ai biết
 *   taskId cũng tải được toàn bộ bản mã và siêu dữ liệu của phòng.
 * - Trả tin theo thứ tự CŨ TRƯỚC MỚI SAU (đảo lại sau khi truy vấn): giao diện chỉ việc chèn cả
 *   khối lên đầu khung chat, không phải tự sắp xếp.
 * - Chỉ trả bản mã và các trường trong AAD; server không giải mã được gì.
 */
export async function handleChatHistory(_ctx, message, webSocket) {
  if (!isInRoom(message.taskId, webSocket)) {
    return sendError(webSocket, 'NOT_IN_ROOM', 'Bạn cần vào phòng chat trước khi xem lịch sử.');
  }

  let cursor = null;
  if (message.before) {
    cursor = await findMessageCursor(message.taskId, message.before);
    if (!cursor) return sendError(webSocket, 'INVALID_CURSOR', 'Không tìm thấy tin nhắn làm mốc.');
  }

  const { rows, hasMore } = await findMessagePage(message.taskId, { cursor, pageSize: WS_HISTORY_PAGE_SIZE });
  sendJson(webSocket, {
    type: 'chat.history',
    taskId: message.taskId,
    messages: rows.reverse().map(row => ({
      id: row.id,
      taskId: row.task_id,
      senderId: row.sender_id,
      senderName: row.sender_name,
      ts: Number(row.ts), // cột BIGINT: mysql2 có thể trả chuỗi khi số lớn (supportBigNumbers)
      nonce: row.nonce,
      ct: row.ct,
      iv: row.iv,
      kind: row.kind,
    })),
    hasMore,
  });
}
