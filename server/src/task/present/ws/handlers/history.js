// Handler lịch sử chat (gói M08-R06).
import { isInRoom } from '../../../infra/realtime/rooms.js';
import { sendJson, sendError } from '../../../infra/realtime/connections.js';
import { chatService } from '../../../wiring.js';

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

  const page = await chatService.historyPage(message.taskId, message.before);
  if (!page.ok) return sendError(webSocket, page.code, page.message);
  sendJson(webSocket, {
    type: 'chat.history',
    taskId: message.taskId,
    messages: page.rows.map(row => ({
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
    hasMore: page.hasMore,
  });
}
