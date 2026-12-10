// Handler tin chat (gói M08-R05).
import { insertMessage } from '../../db/messages.js';
import { isInRoom, isRoomLocked, broadcastToRoom } from '../rooms.js';
import { sendError } from '../connections.js';

/**
 * chat.send: lưu tin rồi phát tới mọi người trong phòng (kể cả người gửi, để biết tin đã tới server).
 *
 * - Phải đã join phòng: lúc join đã kiểm quyền (canViewTask). Không bắt điều kiện này thì ai biết
 *   taskId cũng gửi được tin vào phòng người khác.
 * - senderId lấy từ ctx (danh tính của vé), KHÔNG lấy từ frame. Người nhận dùng senderId này để
 *   dựng AAD "{taskId}:{senderId}:{ts}:{nonce}" khi giải mã (mục 9.4). Ai khai sai danh tính thì bản
 *   mã không giải được, vì AAD lúc mã hóa khác AAD lúc giải mã.
 * - Phòng đang khóa (Lãnh đạo đang đóng nhiệm vụ, GĐ7) thì không nhận tin mới: tin lọt vào sau lúc
 *   tính dấu vân tay sẽ làm dấu vân tay không còn khớp.
 * - LƯU TRƯỚC, PHÁT SAU: lưu lỗi thì không ai nhận tin, tránh cảnh người khác thấy tin mà tải lại
 *   trang thì tin biến mất.
 */
export async function handleChatSend(ctx, message, webSocket) {
  if (!isInRoom(message.taskId, webSocket)) {
    return sendError(webSocket, 'NOT_IN_ROOM', 'Bạn cần vào phòng chat trước khi gửi tin.');
  }
  if (isRoomLocked(message.taskId)) {
    return sendError(webSocket, 'ROOM_LOCKED', 'Nhiệm vụ đang được đóng, tạm thời không gửi được tin.');
  }

  const storedMessage = {
    id: message.id,
    taskId: message.taskId,
    senderId: ctx.userId,
    ts: message.ts,
    nonce: message.nonce,
    ct: message.payload.ct,
    iv: message.payload.iv,
  };
  try {
    await insertMessage(storedMessage);
  } catch (error) {
    // Trùng id (client gửi lại cùng một tin): báo cho client biết, không lưu lần hai
    if (error.code === 'ER_DUP_ENTRY') {
      return sendError(webSocket, 'DUPLICATE_MESSAGE', 'Tin nhắn này đã được gửi.');
    }
    throw error;
  }

  broadcastToRoom(message.taskId, {
    type: 'chat.message',
    ...storedMessage,
    senderName: ctx.displayName,
    kind: 'USER',
  });
}
