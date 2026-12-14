// Router /api/v1/server-key: khóa CÔNG KHAI của server, dùng để kiểm biên nhận và mốc neo (A GĐ7).
//
// Không cần đăng nhập: khóa công khai không có gì bí mật, và công cụ kiểm độc lập (hay một người
// ngoài được nhờ làm chứng) phải lấy được mà không cần tài khoản.
// Trình duyệt GHI NHỚ mã khóa lần đầu thấy (tin ở lần đầu, giống SSH). Các lần sau mã khóa khác thì
// báo động: có thể server đã bị thay, hoặc khóa bị sinh lại.
import { Router } from 'express';
import { asyncHandler } from '../platform/http.js';
import { getServerSigningKey } from '../audit/serverSigningKey.js';

export const serverKeyRouter = Router();

serverKeyRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const { publicKeyJwk, keyId } = await getServerSigningKey();
    res.json({ publicKey: publicKeyJwk, keyId, algorithm: 'ECDSA-P256-SHA256' });
  }),
);
