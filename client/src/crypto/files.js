// Mã hóa file đính kèm (M06-R08, mục 9.4).
//
// Mỗi file có KHÓA FILE riêng (AES-256-GCM, 32 byte ngẫu nhiên), không dùng thẳng khóa nhiệm vụ. Khóa
// file được cất ở chỗ khác tùy loại file:
//   - file của form giao: khóa file nằm trong encMeta, mã hóa bằng khóa nhiệm vụ (cả nhóm đọc được);
//   - file của bài nộp: khóa file nằm trong encContent, mã hóa tới Lãnh đạo (chỉ Lãnh đạo đọc được).
// Nhờ vậy cùng một cách mã hóa file dùng được cho cả hai trường hợp; chỉ chỗ cất khóa là khác.
import { sha256Hex } from '@taskledger/shared';
import { bytesToBase64, base64ToBytes, randomBytes } from './encoding.js';

const subtle = globalThis.crypto.subtle;

/** 10 MB, cùng giới hạn với server M05 (MAX_ATTACHMENT_BYTES = 10 MB + 16 byte tag). */
export const MAX_FILE_BYTES = 10 * 1024 * 1024;

/**
 * IV cố định 12 byte 0. Bình thường GCM cấm dùng lại IV, nhưng điều cấm là dùng lại cặp (KHÓA, IV).
 * Ở đây mỗi khóa file sinh mới và chỉ mã hóa đúng MỘT file một lần, nên cặp (khóa, IV) không bao giờ
 * lặp. Lợi ích: không phải cất IV ở đâu, và file mã hóa dài đúng bằng file gốc + 16 byte tag, khớp
 * giới hạn 10 MB + 16 của server. Ghép IV ngẫu nhiên vào đầu file thì file đúng 10 MB sẽ bị từ chối.
 * Hệ quả bắt buộc: KHÔNG BAO GIỜ dùng lại một khóa file cho file thứ hai.
 */
const FILE_IV = new Uint8Array(12);

/** File quá 10 MB: báo sớm trong trình duyệt, khỏi mất công mã hóa rồi bị server trả 413. */
export class FileTooLargeError extends Error {
  constructor() {
    super('File vượt quá 10 MB.');
    this.name = 'FileTooLarge';
  }
}

/**
 * Mã hóa một file (File hoặc Blob).
 * @returns {Promise<{ blob: Blob, fileKeyRaw: string, sha256: string }>}
 *   blob: bản mã để upload; fileKeyRaw: Base64 của khóa file 32 byte (cất vào encMeta/encContent);
 *   sha256: "0x" + hex của BẢN MÃ, đúng giá trị server tự tính lúc nhận file và đưa vào formHash.
 */
export async function encryptFile(file) {
  if (file.size > MAX_FILE_BYTES) throw new FileTooLargeError();

  const fileKeyBytes = randomBytes(32);
  const fileKey = await subtle.importKey('raw', fileKeyBytes, { name: 'AES-GCM' }, false, ['encrypt']);
  const cipherBytes = new Uint8Array(
    await subtle.encrypt({ name: 'AES-GCM', iv: FILE_IV }, fileKey, await file.arrayBuffer()),
  );
  return {
    // application/octet-stream: bản mã không phải PDF hay ảnh, không để ai đoán kiểu file theo tên.
    blob: new Blob([cipherBytes], { type: 'application/octet-stream' }),
    fileKeyRaw: bytesToBase64(fileKeyBytes),
    sha256: await sha256Hex(cipherBytes),
  };
}

/**
 * Giải mã file tải về. Bản mã bị sửa hay sai khóa thì ném lỗi (tag GCM không khớp).
 * @param {Blob} encryptedBlob
 * @param {string} fileKeyRaw Base64 của khóa file
 * @param {string} [mimeType] kiểu file gốc (lấy từ encMeta) để trình duyệt mở đúng
 * @returns {Promise<Blob>}
 */
export async function decryptFile(encryptedBlob, fileKeyRaw, mimeType = 'application/octet-stream') {
  const fileKey = await subtle.importKey('raw', base64ToBytes(fileKeyRaw), { name: 'AES-GCM' }, false, [
    'decrypt',
  ]);
  const plainBytes = await subtle.decrypt(
    { name: 'AES-GCM', iv: FILE_IV },
    fileKey,
    await encryptedBlob.arrayBuffer(),
  );
  return new Blob([plainBytes], { type: mimeType });
}
