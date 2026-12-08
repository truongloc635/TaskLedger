// Router /api/v1/auth (gói M02).
// GĐ2: tách lớp (password, tokens, cookies, errors, schemas), validate bằng zod,
// chống dò username qua thời gian phản hồi, chặn tài khoản không ACTIVE, thêm logout.
import { Router } from 'express';
import { requireAuth, asyncHandler, httpError } from '../auth/index.js';
import { verifyPassword } from '../auth/password.js';
import { signAccessToken } from '../auth/tokens.js';
import { setAccessCookie, clearAccessCookie } from '../auth/cookies.js';
import { loginSchema } from '../auth/schemas.js';
import { findByUsername, findById, toPublicUser } from '../db/users.js';

export const authRouter = Router();

const badCredentials = () => httpError(401, 'BAD_CREDENTIALS', 'Sai thông tin đăng nhập.');

authRouter.post(
  '/login',
  asyncHandler(async (req, res) => {
    const { username, password } = loginSchema.parse(req.body);
    const user = await findByUsername(username);
    // Luôn chạy argon2, kể cả khi không có user (verifyPassword dùng hash giả), để thời gian
    // phản hồi không tiết lộ username có tồn tại hay không.
    const passwordOk = await verifyPassword(user?.password_hash, password);
    // Kiểm tra trạng thái SAU khi đã chạy argon2 và trả cùng thông báo, cũng vì lý do trên.
    // GĐ3 tách riêng trường hợp đang bị khóa (423 kèm thời gian còn lại).
    if (!user || !passwordOk || user.status !== 'ACTIVE') throw badCredentials();

    setAccessCookie(res, signAccessToken(user.id));
    res.json({ user: toPublicUser(user) });
  }),
);

authRouter.get(
  '/me',
  requireAuth,
  asyncHandler(async (req, res) => {
    res.json({ user: toPublicUser(await findById(req.user.id)) });
  }),
);

// Đăng xuất luôn thành công, kể cả khi đã hết phiên: chỉ xóa cookie.
// GĐ5 thêm thu hồi refresh token, GĐ7 ghi nhật ký LOGOUT.
authRouter.post('/logout', (_req, res) => {
  clearAccessCookie(res);
  res.status(204).end();
});
