// Router /api/v1/me: khóa mã hóa của chính người gọi (M02-R10, US-02 bước 3, SC03, SC04).
//
// Cặp khóa ECDH P-256 sinh trong trình duyệt (M06), và từ A GĐ6 thêm cặp khóa KÝ ECDSA P-256 để ký
// mỗi hành động trên nhiệm vụ. Server chỉ nhận khóa công khai và khóa bí mật
// ĐÃ BỌC bằng mật khẩu khóa (người dùng tự đặt, server không biết), nên không bao giờ đọc được nội
// dung mật. Hệ quả (mục 14 tài liệu thiết kế): quên mật khẩu khóa là mất quyền đọc dữ liệu cũ,
// Quản trị viên không khôi phục được.
import { createPublicKey } from 'node:crypto';
import { Router } from 'express';
import { ROLE } from '@taskledger/shared';
import { requireAuth, requireRole, asyncHandler, httpError } from '../auth/index.js';
import { putKeysSchema } from '../auth/schemas.js';
import { setKeysOnce, findKeys } from '../db/users.js';

export const meRouter = Router();

// Quản trị viên không tham gia nhiệm vụ nên không có khóa mã hóa (mục 12 tài liệu thiết kế)
meRouter.use(requireAuth, requireRole(ROLE.LEADER, ROLE.STAFF));

/** Điểm (x, y) phải nằm trên đường cong P-256, không thì người khác mã hóa cho khóa này sẽ hỏng. */
function assertValidPublicKey({ kty, crv, x, y }) {
  try {
    createPublicKey({ key: { kty, crv, x, y }, format: 'jwk' });
  } catch {
    throw httpError(400, 'INVALID_PUBLIC_KEY', 'Khóa công khai không hợp lệ.');
  }
}

// Chỉ đặt được một lần: thay khóa là mất quyền đọc mọi nhiệm vụ đã mã hóa cho khóa cũ, và kẻ cắp
// được phiên cũng không thay được bằng khóa của mình để đọc các nhiệm vụ giao sau này.
meRouter.put(
  '/keys',
  asyncHandler(async (req, res) => {
    const { publicKey, encPrivateKey, signingPublicKey } = putKeysSchema.parse(req.body);
    assertValidPublicKey(publicKey);
    assertValidPublicKey(signingPublicKey);
    // Khóa ký là cặp RIÊNG, không dùng lại khóa ECDH: một khóa dùng cho hai việc (mã hóa và ký) là
    // điều các chuẩn mật mã khuyên tránh, vì lỗi ở việc này có thể làm lộ khóa của việc kia.
    if (signingPublicKey.x === publicKey.x && signingPublicKey.y === publicKey.y) {
      throw httpError(400, 'SAME_KEY', 'Khóa ký phải khác khóa mã hóa.');
    }
    if (!(await setKeysOnce(req.user.id, publicKey, encPrivateKey, signingPublicKey))) {
      throw httpError(409, 'KEYS_ALREADY_SET', 'Tài khoản đã có khóa mã hóa, không thể đặt lại.');
    }
    res.status(201).json({ publicKey, signingPublicKey });
  }),
);

// Trả khóa bí mật ĐÃ BỌC để trình duyệt mở bằng mật khẩu khóa (SC04). Chỉ của chính người gọi.
meRouter.get(
  '/keys',
  asyncHandler(async (req, res) => {
    const row = await findKeys(req.user.id);
    if (!row?.public_key) throw httpError(404, 'KEYS_NOT_SET', 'Tài khoản chưa tạo khóa mã hóa.');
    res.json({
      publicKey: row.public_key,
      encPrivateKey: row.enc_private_key,
      signingPublicKey: row.signing_public_key, // null: tài khoản tạo khóa trước GĐ6
    });
  }),
);
