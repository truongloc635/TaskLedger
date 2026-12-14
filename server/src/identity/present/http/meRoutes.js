// Router /api/v1/me: khóa mã hóa của chính người gọi (identity/present; M02-R10, SC03, SC04).
//
// Cặp khóa ECDH P-256 sinh trong trình duyệt (M06), và từ A GĐ6 thêm cặp khóa KÝ ECDSA P-256 để ký
// mỗi hành động trên nhiệm vụ.
// A GĐ9: server CHỈ nhận và trả hai khóa CÔNG KHAI. Khóa bí mật (đã bọc bằng mật khẩu khóa) nằm lại
// trên thiết bị đã tạo khóa, không bao giờ lên server. Hệ quả:
//   - Máy mới đăng nhập đúng tài khoản vẫn không có gì để mở: không đọc được nhiệm vụ, chat.
//   - Server (hay kẻ lấy được database) không có bản bọc nào để dò mật khẩu khóa offline.
//   - Mất thiết bị, quên mật khẩu khóa là mất quyền đọc dữ liệu cũ, Quản trị viên không khôi phục được.
// Luật kiểm khóa nằm ở domain/keys.js, use case ở application/keyService.js.
import { Router } from 'express';
import { ROLE } from '@taskledger/shared';
import { asyncHandler } from '../../../platform/http.js';
import { keyService } from '../../wiring.js';
import { requireAuth, requireRole } from './middleware.js';
import { putKeysSchema } from './schemas.js';

export const meRouter = Router();

// Quản trị viên không tham gia nhiệm vụ nên không có khóa mã hóa (mục 12 tài liệu thiết kế)
meRouter.use(requireAuth, requireRole(ROLE.LEADER, ROLE.STAFF));

meRouter.put(
  '/keys',
  asyncHandler(async (req, res) => {
    const keys = putKeysSchema.parse(req.body);
    res.status(201).json(await keyService.setKeys(req.user.id, keys));
  }),
);

meRouter.get(
  '/keys',
  asyncHandler(async (req, res) => {
    res.json(await keyService.getKeys(req.user.id));
  }),
);
