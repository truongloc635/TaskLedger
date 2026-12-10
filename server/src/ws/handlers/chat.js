// Handler tin chat (gói M08-R05).
import { openConnections, sendJson } from '../connections.js';

/**
 * chat.send: phát tin cho người khác dưới dạng chat.message.
 * senderId lấy từ ctx (danh tính của vé), KHÔNG lấy từ frame: người nhận dùng senderId này để
 * dựng AAD "{taskId}:{senderId}:{ts}:{nonce}" khi giải mã (mục 9.4). Ai khai sai danh tính thì bản
 * mã không giải được, vì AAD lúc mã hóa khác AAD lúc giải mã.
 */
export function handleChatSend(ctx, message) {
  const chatMessage = {
    type: 'chat.message',
    id: message.id,
    taskId: message.taskId,
    senderId: ctx.userId,
    ts: message.ts,
    nonce: message.nonce,
    ct: message.payload.ct,
    iv: message.payload.iv,
    kind: 'USER',
  };
  // GĐ3 vẫn phát cho mọi kết nối (chưa có phòng); GĐ4 chỉ phát trong phòng của nhiệm vụ
  for (const connection of openConnections) sendJson(connection, chatMessage);
}
