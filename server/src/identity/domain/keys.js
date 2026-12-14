// Luật về hai khóa CÔNG KHAI của người dùng (M02-R10, A GĐ6, GĐ9). Hàm thuần.
//
// node:crypto ở đây chỉ dùng để TÍNH (kiểm điểm có nằm trên đường cong không), không đọc ghi gì bên
// ngoài, nên vẫn thuộc domain.
import { createPublicKey } from 'node:crypto';
import { appError, ERROR_KIND } from '../../platform/errors.js';

/** Điểm (x, y) phải nằm trên đường cong P-256, không thì người khác mã hóa cho khóa này sẽ hỏng. */
function isOnCurve({ kty, crv, x, y }) {
  try {
    createPublicKey({ key: { kty, crv, x, y }, format: 'jwk' });
    return true;
  } catch {
    return false;
  }
}

/** Kiểm cặp khóa (mã hóa, ký) người dùng gửi lên. Sai thì ném lỗi. */
export function assertValidKeyPair(publicKey, signingPublicKey) {
  if (!isOnCurve(publicKey) || !isOnCurve(signingPublicKey)) {
    throw appError(ERROR_KIND.INVALID, 'INVALID_PUBLIC_KEY', 'Khóa công khai không hợp lệ.');
  }
  // Khóa ký là cặp RIÊNG, không dùng lại khóa ECDH: một khóa dùng cho hai việc (mã hóa và ký) là
  // điều các chuẩn mật mã khuyên tránh, vì lỗi ở việc này có thể làm lộ khóa của việc kia.
  if (signingPublicKey.x === publicKey.x && signingPublicKey.y === publicKey.y) {
    throw appError(ERROR_KIND.INVALID, 'SAME_KEY', 'Khóa ký phải khác khóa mã hóa.');
  }
}
