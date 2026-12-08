// Router /api/v1/auth (gói M02).
// GĐ1: bản thô nhất chạy được: đăng nhập bằng mật khẩu, nhận cookie JWT, xem thông tin mình.
// Các giai đoạn sau sẽ tách lớp, thêm validate, khóa tài khoản, 2FA, refresh token, CSRF, nhật ký.
import { Router } from 'express';
import argon2 from 'argon2';
import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { findByUsername, findById } from '../db/users.js';

export const authRouter = Router();

const ACCESS_COOKIE = 'tl_at';
const ACCESS_TTL_SEC = 15 * 60;

// Chỉ trả những trường an toàn, không bao giờ trả password_hash hay bí mật 2FA.
const publicUser = u => ({
  id: u.id,
  username: u.username,
  displayName: u.display_name,
  role: u.role,
  clearance: u.clearance,
});

const badCredentials = res =>
  res.status(401).json({ error: { code: 'BAD_CREDENTIALS', message: 'Sai thông tin đăng nhập.' } });

// Express 4 không tự bắt lỗi của hàm async: lỗi phải chuyển cho next(), nếu không một request
// lỗi có thể làm sập cả tiến trình Node.
authRouter.post('/login', async (req, res, next) => {
  try {
    const { username, password } = req.body || {};
    // Kiểm tra tối thiểu; GĐ2 thay bằng schema zod đầy đủ.
    if (typeof username !== 'string' || typeof password !== 'string') return badCredentials(res);

    const user = await findByUsername(username);
    if (!user || !(await argon2.verify(user.password_hash, password))) return badCredentials(res);

    const token = jwt.sign({ sub: user.id }, config.jwtSecret, {
      algorithm: 'HS256',
      expiresIn: ACCESS_TTL_SEC,
    });
    res.cookie(ACCESS_COOKIE, token, {
      httpOnly: true, // JavaScript trên trang không đọc được cookie (chống lấy cắp qua XSS)
      secure: true, // chỉ gửi qua HTTPS
      sameSite: 'strict', // không gửi kèm request từ trang khác
      maxAge: ACCESS_TTL_SEC * 1000,
      path: '/',
    });
    res.json({ user: publicUser(user) });
  } catch (err) {
    next(err);
  }
});

authRouter.get('/me', async (req, res) => {
  try {
    const payload = jwt.verify(req.cookies[ACCESS_COOKIE], config.jwtSecret, { algorithms: ['HS256'] });
    const user = await findById(payload.sub);
    if (!user) throw new Error('user không còn');
    res.json({ user: publicUser(user) });
  } catch {
    res.status(401).json({ error: { code: 'UNAUTHENTICATED', message: 'Bạn chưa đăng nhập.' } });
  }
});
