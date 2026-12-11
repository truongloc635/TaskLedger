// Mã hóa đối xứng AES-256-GCM bằng khóa nhiệm vụ (M06-R05, R06, mục 9.4).
//
// Dùng cho: form giao, lý do phản hồi, tin nhắn chat. Mọi thành viên của nhiệm vụ cùng giữ một khóa
// nhiệm vụ, nên ai trong nhiệm vụ cũng giải được; server chỉ thấy { ct, iv }.
//
// Vì sao AES-GCM: vừa mã hóa vừa XÁC THỰC. Bản mã bị sửa dù 1 bit thì tag 16 byte ở cuối không khớp,
// giải mã ném lỗi chứ không trả ra rác. Đó là tiêu chí nghiệm thu 2.
import { bytesToBase64, base64ToBytes, textToBytes, bytesToText, randomBytes } from './encoding.js';

const subtle = globalThis.crypto.subtle;

/** GCM chuẩn dùng IV 12 byte. */
export const IV_BYTES = 12;

/**
 * Mã hóa văn bản.
 * IV ngẫu nhiên MỚI cho mỗi lần gọi: GCM dùng lại cùng (khóa, IV) cho hai bản tin khác nhau thì kẻ
 * nghe lén XOR hai bản mã ra XOR hai bản rõ, và giả mạo được tag. Khóa nhiệm vụ dùng cho cả nghìn tin
 * chat, nên IV không bao giờ được đếm tay hay cố định.
 * @param {CryptoKey} key khóa AES-GCM
 * @param {string} text
 * @param {string} [aad] dữ liệu đi kèm được xác thực nhưng không mã hóa (AAD của chat, mục 9.4)
 * @returns {Promise<{ ct: string, iv: string }>}
 */
export async function encryptText(key, text, aad) {
  const iv = randomBytes(IV_BYTES);
  const algorithm = { name: 'AES-GCM', iv };
  if (aad !== undefined) algorithm.additionalData = textToBytes(aad);
  const cipherBytes = await subtle.encrypt(algorithm, key, textToBytes(text));
  return { ct: bytesToBase64(cipherBytes), iv: bytesToBase64(iv) };
}

/**
 * Giải mã. Bản mã bị sửa, IV bị sửa, sai khóa hay sai AAD đều làm tag không khớp: Web Crypto ném
 * OperationError, không bao giờ trả về văn bản sai.
 * @param {CryptoKey} key
 * @param {{ ct: string, iv: string }} encrypted
 * @param {string} [aad] phải ĐÚNG chuỗi đã dùng lúc mã hóa
 */
export async function decryptText(key, encrypted, aad) {
  const algorithm = { name: 'AES-GCM', iv: base64ToBytes(encrypted.iv) };
  if (aad !== undefined) algorithm.additionalData = textToBytes(aad);
  const plainBytes = await subtle.decrypt(algorithm, key, base64ToBytes(encrypted.ct));
  return bytesToText(plainBytes);
}

/**
 * AAD của tin nhắn chat: "{taskId}:{senderId}:{ts}:{nonce}" (M06-R06).
 * Người nhận dựng lại AAD bằng senderId DO SERVER ĐÓNG DẤU, không lấy từ nội dung tin. Kẻ gian gửi tin
 * mà khai mình là người khác thì AAD lệch, giải mã thất bại: không mạo danh được dù có khóa nhiệm vụ.
 */
export const chatAad = (taskId, senderId, ts, nonce) => `${taskId}:${senderId}:${ts}:${nonce}`;

/** Nonce của tin chat: 16 byte ngẫu nhiên dạng Base64. Server dùng để chặn gửi lại (mục 11.2). */
export const newNonce = () => bytesToBase64(randomBytes(16));
