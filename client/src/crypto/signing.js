// Ký hành động trên nhiệm vụ bằng khóa ký của người dùng (A GĐ6).
//
// Câu được ký do buildActionStatement (shared/) dựng: server dựng lại ĐÚNG câu đó từ dữ liệu nó tự
// tính rồi kiểm chữ ký, nên trình duyệt chỉ gửi chữ ký, không gửi câu. Ký sai dữ liệu (ví dụ hash của
// một bản mã khác bản mã gửi đi) thì server từ chối và không ghi gì.
import { buildActionStatement } from '@taskledger/shared';
import { bytesToBase64, textToBytes } from './encoding.js';

const subtle = globalThis.crypto.subtle;

/**
 * @param {CryptoKey} signingKey  khóa ký bí mật (keyStore.getSigningKey())
 * @param {{ taskId: string, action: string, actorId: string, dataHash: string }} fields
 * @returns {Promise<{ value: string, signedAt: string }>}  đúng dạng body.signature của server
 */
export async function signTaskAction(signingKey, { taskId, action, actorId, dataHash }) {
  if (!signingKey) throw new Error('Chưa mở khóa ký: hãy mở khóa mã hóa trước.');
  // toISOString luôn ra đúng dạng server chờ: mili giây và múi giờ Z.
  const signedAt = new Date().toISOString();
  const statement = buildActionStatement({ taskId, action, actorId, dataHash, signedAt });
  // Web Crypto ký ECDSA ra dạng r ‖ s (64 byte với P-256); server kiểm với dsaEncoding 'ieee-p1363'.
  const signatureBytes = await subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    signingKey,
    textToBytes(statement),
  );
  return { value: bytesToBase64(new Uint8Array(signatureBytes)), signedAt };
}
