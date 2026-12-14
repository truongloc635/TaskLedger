// Router /api/v1/me: khóa mã hóa của chính người gọi (M02-R10, US-02 bước 3, SC03, SC04).
//
// Cặp khóa ECDH P-256 sinh trong trình duyệt (M06), và từ A GĐ6 thêm cặp khóa KÝ ECDSA P-256 để ký
// mỗi hành động trên nhiệm vụ.
// A GĐ9: server CHỈ nhận và trả hai khóa CÔNG KHAI. Khóa bí mật (đã bọc bằng mật khẩu khóa) nằm lại
// trên thiết bị đã tạo khóa, không bao giờ lên server. Hệ quả:
//   - Máy mới đăng nhập đúng tài khoản vẫn không có gì để mở: không đọc được nhiệm vụ, chat.
//   - Server (hay kẻ lấy được database) không có bản bọc nào để dò mật khẩu khóa offline.
//   - Mất thiết bị, quên mật khẩu khóa là mất quyền đọc dữ liệu cũ, Quản trị viên không khôi phục được.
import { createPublicKey } from 'node:crypto';
import { Router } from 'express';
import { ROLE } from '@taskledger/shared';
import { requireAuth, requireRole } from '../auth/index.js';
import { asyncHandler, httpError } from '../platform/http.js';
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
    const { publicKey, signingPublicKey } = putKeysSchema.parse(req.body);
    assertValidPublicKey(publicKey);
    assertValidPublicKey(signingPublicKey);
    // Khóa ký là cặp RIÊNG, không dùng lại khóa ECDH: một khóa dùng cho hai việc (mã hóa và ký) là
    // điều các chuẩn mật mã khuyên tránh, vì lỗi ở việc này có thể làm lộ khóa của việc kia.
    if (signingPublicKey.x === publicKey.x && signingPublicKey.y === publicKey.y) {
      throw httpError(400, 'SAME_KEY', 'Khóa ký phải khác khóa mã hóa.');
    }
    if (!(await setKeysOnce(req.user.id, publicKey, signingPublicKey))) {
      throw httpError(409, 'KEYS_ALREADY_SET', 'Tài khoản đã có khóa mã hóa, không thể đặt lại.');
    }
    res.status(201).json({ publicKey, signingPublicKey });
  }),
);

// Trả hai khóa CÔNG KHAI của chính người gọi. Màn mở khóa (SC04) dùng để đối chiếu: bản bọc cất trên
// thiết bị này có đúng là của khóa đang dùng không (Quản trị viên đã cấp lại khóa thì bản cũ hết hiệu lực).
meRouter.get(
  '/keys',
  asyncHandler(async (req, res) => {
    const row = await findKeys(req.user.id);
    if (!row?.public_key) throw httpError(404, 'KEYS_NOT_SET', 'Tài khoản chưa tạo khóa mã hóa.');
    res.json({
      publicKey: row.public_key,
      signingPublicKey: row.signing_public_key, // null: tài khoản tạo khóa trước GĐ6
    });
  }),
);
