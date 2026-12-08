// Router /api/v1/auth (gói M02).
// GĐ2: tách lớp, validate bằng zod, chống dò username qua thời gian phản hồi, logout.
// GĐ3: khóa tài khoản khi sai nhiều lần (mục 10.2, M02-R03).
import { Router } from 'express';
import { requireAuth, asyncHandler, httpError } from '../auth/index.js';
import { verifyPassword } from '../auth/password.js';
import { signAccessToken } from '../auth/tokens.js';
import { setAccessCookie, clearAccessCookie } from '../auth/cookies.js';
import { loginSchema } from '../auth/schemas.js';
import { lockState, lockedError, recordFailure, resetCounters } from '../auth/lockout.js';
import { padTo } from '../auth/timing.js';
import { findByUsername, findById, toPublicUser } from '../db/users.js';

export const authRouter = Router();

const badCredentials = () => httpError(401, 'BAD_CREDENTIALS', 'Sai thông tin đăng nhập.');

/** Trả 423 kèm header Retry-After (chuẩn HTTP) khi tài khoản đang bị khóa. */
function throwLocked(res, state) {
  if (state.retryAfterSec) res.set('Retry-After', String(state.retryAfterSec));
  throw lockedError(state);
}

authRouter.post(
  '/login',
  asyncHandler(async (req, res) => {
    const { username, password } = loginSchema.parse(req.body);
    const startedAt = performance.now();
    try {
      await login(username, password, res);
    } catch (err) {
      // Mọi lần thất bại về thông tin đăng nhập (401, 423) đều trả sau cùng một thời gian tối thiểu
      if (err.status === 401 || err.status === 423) await padTo(startedAt);
      throw err;
    }
  }),
);

async function login(username, password, res) {
  const user = await findByUsername(username);

  // Đang bị khóa: KHÔNG kiểm mật khẩu (để kẻ tấn công không dò tiếp được), trả thời gian còn lại.
  const locked = user && lockState(user);
  if (locked) throwLocked(res, locked);

  // Luôn chạy argon2, kể cả khi không có user (verifyPassword dùng hash giả), để thời gian
  // phản hồi không tiết lộ username có tồn tại hay không.
  const passwordOk = await verifyPassword(user?.password_hash, password);
  if (!user || user.status !== 'ACTIVE') throw badCredentials();
  if (!passwordOk) {
    const nowLocked = await recordFailure(user.id);
    // Lần sai thứ 5 làm khóa tài khoản: báo ngay để người dùng biết vì sao không đăng nhập được.
    if (nowLocked) throwLocked(res, nowLocked);
    throw badCredentials();
  }

  // GĐ4: khi có 2FA, chỉ reset bộ đếm sau khi qua cả bước mã TOTP.
  await resetCounters(user.id);
  setAccessCookie(res, signAccessToken(user.id));
  res.json({ user: toPublicUser(user) });
}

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
