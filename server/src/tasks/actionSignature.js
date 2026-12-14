// Kiểm chữ ký hành động của người dùng (A GĐ6) TRƯỚC KHI ghi nhật ký.
//
// Server KHÔNG nhận câu được ký từ trình duyệt. Nó tự dựng lại câu đó (buildActionStatement, dùng
// chung với trình duyệt) từ dữ liệu NÓ tin:
//   - actorId  lấy từ phiên đăng nhập
//   - taskId   lấy từ đường dẫn, đã qua kiểm quyền
//   - dataHash server TỰ TÍNH từ bản mã nó sắp lưu (formHash, reasonHash, submissionHash)
// rồi kiểm chữ ký trên câu đó. Hệ quả: chữ ký chỉ khớp khi người dùng đã ký ĐÚNG dữ liệu server sắp
// ghi. Server không thể lấy một chữ ký thật rồi gắn vào dữ liệu khác, và trình duyệt cũng không thể
// ký một đằng rồi gửi bản mã một nẻo.
import { createPublicKey, verify } from 'node:crypto';
import { buildActionStatement, SIGNATURE_MAX_AGE_MS } from '@taskledger/shared';
import { httpError } from '../platform/http.js';
import { query } from '../platform/pool.js';

/**
 * Hàm THUẦN: chữ ký có đúng là của khóa này, trên đúng câu dựng từ các trường này không. Không đụng
 * database, không xét hạn: test (và sau này công cụ kiểm độc lập) dùng lại được.
 * @returns {boolean}
 */
export function isValidActionSignature({ signingPublicKey, taskId, action, actorId, dataHash, signature }) {
  const statement = buildActionStatement({ taskId, action, actorId, dataHash, signedAt: signature.signedAt });
  try {
    return verify(
      'sha256',
      Buffer.from(statement, 'utf8'),
      // Web Crypto ký ra dạng r ‖ s (IEEE P1363), không phải DER như mặc định của OpenSSL.
      { key: createPublicKey({ key: signingPublicKey, format: 'jwk' }), dsaEncoding: 'ieee-p1363' },
      Buffer.from(signature.value, 'base64'),
    );
  } catch {
    return false; // khóa hỏng hay chữ ký sai độ dài: coi như chữ ký sai, không để lộ chi tiết
  }
}

/** Khóa ký công khai (JWK) của người dùng, hoặc null nếu tài khoản chưa có (tạo khóa trước GĐ6). */
async function findSigningPublicKey(userId) {
  const [userRow] = await query('SELECT signing_public_key FROM users WHERE id = ?', [userId]);
  return userRow?.signing_public_key ?? null;
}

/**
 * Ném lỗi nếu chữ ký không hợp lệ; trả về { value, signedAt: Date } để lưu vào nhật ký nếu hợp lệ.
 *
 * @param {object} options
 * @param {string} options.actorId   người làm (req.user.id)
 * @param {string} options.taskId
 * @param {string} options.action    'create' | 'accept' | ... | 'cancel'
 * @param {string} options.dataHash  hash SERVER tự tính cho hành động này
 * @param {{ value: string, signedAt: string }} options.signature  từ body (đã qua schema zod)
 * @param {number} [options.now]     thời điểm hiện tại (test truyền vào để thử chữ ký quá hạn)
 */
export async function assertValidActionSignature({
  actorId,
  taskId,
  action,
  dataHash,
  signature,
  now = Date.now(),
}) {
  const signingPublicKey = await findSigningPublicKey(actorId);
  if (!signingPublicKey) {
    throw httpError(
      409,
      'SIGNING_KEY_MISSING',
      'Tài khoản chưa có khóa ký (khóa tạo trước khi có chữ ký hành động). Hãy báo Quản trị viên (hệ thống chưa có chức năng tạo lại khóa).',
    );
  }

  // Chữ ký quá cũ hoặc "đến từ tương lai" (đồng hồ máy lệch quá xa): từ chối. Kết hợp cột signature
  // UNIQUE trong nhật ký, chữ ký bắt được trên đường truyền không đem ra dùng lại được.
  const signedAtMs = new Date(signature.signedAt).getTime();
  if (!Number.isFinite(signedAtMs) || Math.abs(now - signedAtMs) > SIGNATURE_MAX_AGE_MS) {
    throw httpError(400, 'SIGNATURE_EXPIRED', 'Chữ ký đã quá hạn. Kiểm tra đồng hồ máy rồi thử lại.');
  }

  if (!isValidActionSignature({ signingPublicKey, taskId, action, actorId, dataHash, signature })) {
    throw httpError(
      400,
      'INVALID_SIGNATURE',
      'Chữ ký hành động không khớp với dữ liệu. Không có gì được ghi.',
    );
  }
  return { value: signature.value, signedAt: new Date(signedAtMs) };
}
