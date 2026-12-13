// Ký hành động trên nhiệm vụ bằng khóa ký của người dùng (A GĐ6).
//
// Câu được ký do buildActionStatement (shared/) dựng: server dựng lại ĐÚNG câu đó từ dữ liệu nó tự
// tính rồi kiểm chữ ký, nên trình duyệt chỉ gửi chữ ký, không gửi câu. Ký sai dữ liệu (ví dụ hash của
// một bản mã khác bản mã gửi đi) thì server từ chối và không ghi gì.
import { buildActionStatement } from '@taskledger/shared';
import { base64ToBytes, bytesToBase64, textToBytes } from './encoding.js';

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

/**
 * Kiểm một chữ ký ECDSA P-256 (r ‖ s, Base64) trên một câu, bằng khóa công khai JWK (A GĐ7). Dùng
 * cho cả chữ ký người dùng (GĐ6) lẫn chữ ký server trên biên nhận và mốc neo.
 * Khóa hỏng hay chữ ký sai định dạng thì trả false, không ném lỗi: với người kiểm, đó đều là "không khớp".
 * @returns {Promise<boolean>}
 */
export async function verifyEcdsaSignature(publicKeyJwk, statement, signatureBase64) {
  try {
    const { crv, kty, x, y } = publicKeyJwk;
    const publicKey = await subtle.importKey(
      'jwk',
      { crv, kty, x, y },
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    );
    return await subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      publicKey,
      base64ToBytes(signatureBase64),
      textToBytes(statement),
    );
  } catch {
    return false;
  }
}
