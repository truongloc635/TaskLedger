// Mã hóa tin chat đầu-cuối (M07-R09, mục 9.4). Server chỉ thấy bản mã.
//
// AAD = "{taskId}:{senderId}:{ts}:{nonce}". AAD không bị mã hóa nhưng được GCM xác thực cùng bản mã:
//   - senderId: server điền từ vé khi phát lại. Ai mạo danh người khác thì AAD lúc giải khác lúc mã,
//     giải mã thất bại, tin bị loại.
//   - taskId: không bê được tin của phòng này sang phòng khác.
//   - ts, nonce: không phát lại được tin cũ với thời điểm mới.
import { encryptText, decryptText, chatAad, newNonce } from '../crypto/index.js';

export const CHAT_MAX_LENGTH = 2000;

/**
 * Các trường cho frame chat.send. id, ts, nonce sinh ở đây (không để ws client sinh) vì chúng phải
 * nằm trong AAD TRƯỚC khi mã hóa.
 */
export async function encryptChatMessage(taskKey, taskId, senderId, text) {
  const id = crypto.randomUUID();
  const ts = Date.now();
  const nonce = newNonce();
  const payload = await encryptText(taskKey, text, chatAad(taskId, senderId, ts, nonce));
  return { id, ts, nonce, payload };
}

/** Giải một tin (từ chat.message hoặc chat.history). null nếu không giải được: bị sửa hay mạo danh. */
export async function decryptChatMessage(taskKey, message) {
  try {
    return await decryptText(
      taskKey,
      { ct: message.ct, iv: message.iv },
      chatAad(message.taskId, message.senderId, message.ts, message.nonce),
    );
  } catch {
    return null;
  }
}

/** Gửi một tin văn bản vào phòng (dùng cả cho việc tự đăng lý do làm lại vào chat). */
export async function sendChatText(wsClient, taskKey, taskId, senderId, text) {
  const fields = await encryptChatMessage(taskKey, taskId, senderId, text);
  return wsClient.send('chat.send', taskId, fields);
}
