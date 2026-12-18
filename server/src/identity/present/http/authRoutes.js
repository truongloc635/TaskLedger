// Router /api/v1/auth (identity/present; gói M02).
//
// Route chỉ làm phần HTTP: kiểm body bằng zod, đọc/đặt cookie, gọi use case ở authService
// (application/authService.js), trả JSON. Luật đăng nhập, khóa tài khoản, 2FA nằm ở application và
// domain.
//
// Luồng đăng nhập:
//   POST /login  đúng mật khẩu, ĐÃ bật 2FA  → cookie tạm tl_pre (5 phút), trả { next: 'TOTP' }
//                 → POST /2fa/verify { code } → cookie phiên thật tl_at, trả { next: 'DONE' | 'SETUP' }
//   POST /login  đúng mật khẩu, CHƯA bật 2FA → cookie tl_at nhưng requireAuth chặn mọi API nghiệp vụ
//                 (403 SETUP_REQUIRED), trả { next: 'SETUP' }
//                 → POST /2fa/setup (lấy QR) → POST /2fa/enable { code }
//
// Phiên: đăng nhập đầy đủ cấp tl_at (JWT 15 phút) + tl_rt (refresh 7 ngày). Hết 15 phút client gọi
//   POST /refresh → cặp cookie mới, token cũ bị thu hồi. Gửi lại token cũ → thu hồi MỌI phiên.
// Giới hạn 10 request/phút/IP cho login, 2fa/verify, đổi mật khẩu (M02-R15). CSRF kiểm ở app.js.
import { Router } from 'express';
import { asyncHandler, httpStatusOf } from '../../../platform/http.js';
import { setupStatus } from '../../domain/user.js';
import { authService } from '../../wiring.js';
import { requireSession } from './middleware.js';
import {
  ACCESS_COOKIE,
  PRE2FA_COOKIE,
  REFRESH_COOKIE,
  setPre2faCookie,
  clearPre2faCookie,
  setSessionCookies,
  clearSessionCookies,
} from './cookies.js';
import { CSRF_COOKIE } from '../../../platform/csrf.js';
import { loginLimiter, totpVerifyLimiter, changePasswordLimiter } from './rateLimit.js';
import { loginSchema, totpCodeSchema, changePasswordSchema } from './schemas.js';
import { padTo } from './timing.js';
import { clientOf } from './client.js';
import { toPublicUser } from './userViews.js';

export const authRouter = Router();

/** Đăng nhập đầy đủ xong: đặt cookie phiên, trả user và việc còn phải thiết lập. */
function sendSession(res, { session, user }) {
  setSessionCookies(res, session);
  const setup = setupStatus(user);
  res.json({ user: toPublicUser(user), setup, next: setup.done ? 'DONE' : 'SETUP' });
}

// ---------- Bước 1: mật khẩu ----------

authRouter.post(
  '/login',
  loginLimiter,
  asyncHandler(async (req, res) => {
    const { username, password } = loginSchema.parse(req.body);
    const startedAt = performance.now();
    let result;
    try {
      result = await authService.login({ username, password }, clientOf(req));
    } catch (err) {
      // Mọi lần thất bại về thông tin đăng nhập (401, 423) đều trả sau cùng một thời gian tối thiểu,
      // để thời gian phản hồi không tiết lộ đã chạy nhánh nào (xem timing.js).
      const status = httpStatusOf(err);
      if (status === 401 || status === 423) await padTo(startedAt);
      throw err;
    }
    if (result.next === 'TOTP') {
      setPre2faCookie(res, result.pre2faToken);
      return res.json({ next: 'TOTP' });
    }
    sendSession(res, result);
  }),
);

// ---------- Bước 2: mã 2FA ----------

authRouter.post(
  '/2fa/verify',
  totpVerifyLimiter,
  asyncHandler(async (req, res) => {
    const { code } = totpCodeSchema.parse(req.body);
    const result = await authService.verifyTotp(
      { pre2faToken: req.cookies?.[PRE2FA_COOKIE], code },
      clientOf(req),
    );
    clearPre2faCookie(res);
    sendSession(res, result);
  }),
);

// ---------- Thiết lập 2FA lần đầu (US-02) ----------

authRouter.post(
  '/2fa/setup',
  requireSession,
  asyncHandler(async (req, res) => {
    res.json(await authService.setupTotp({ userId: req.user.id, username: req.user.username }));
  }),
);

authRouter.post(
  '/2fa/enable',
  requireSession,
  asyncHandler(async (req, res) => {
    const { code } = totpCodeSchema.parse(req.body);
    const setup = await authService.enableTotp({ userId: req.user.id, code }, clientOf(req));
    res.json({ setup });
  }),
);

// ---------- Đổi mật khẩu (M02-R08, US-02 bước 1) ----------

authRouter.post(
  '/password',
  changePasswordLimiter,
  requireSession, // được gọi cả khi chưa xong thiết lập: đây chính là bước đổi mật khẩu tạm
  asyncHandler(async (req, res) => {
    const { oldPassword, newPassword, code } = changePasswordSchema.parse(req.body);
    const setup = await authService.changePassword(
      { userId: req.user.id, sessionId: req.sessionId, oldPassword, newPassword, code },
      clientOf(req),
    );
    res.json({ setup });
  }),
);

// ---------- Phiên ----------

authRouter.get(
  '/me',
  requireSession,
  asyncHandler(async (req, res) => {
    const user = await authService.getCurrentUser(req.user.id);
    res.json({ user: toPublicUser(user), setup: setupStatus(user) });
  }),
);

// Không cần access token còn hạn (thường gọi đúng lúc nó vừa hết hạn); chỉ cần refresh token.
authRouter.post(
  '/refresh',
  asyncHandler(async (req, res) => {
    let result;
    try {
      result = await authService.refreshSession(req.cookies?.[REFRESH_COOKIE], clientOf(req));
    } catch (err) {
      // Không gia hạn được: xóa cookie phiên để trình duyệt không gửi lại token hỏng nữa
      if (err.code === 'SESSION_EXPIRED') clearSessionCookies(res);
      throw err;
    }
    // Middleware csrf đã kiểm cookie csrf khớp header: giữ nguyên giá trị, chỉ gia hạn
    setSessionCookies(res, result.session, req.cookies[CSRF_COOKIE]);
    res.json({ user: toPublicUser(result.user), setup: setupStatus(result.user) });
  }),
);

// Đăng xuất luôn trả 204, kể cả khi đã hết phiên. Thu hồi phiên hiện tại ở DB: access token và
// refresh token của phiên này hết dùng được ngay. Phiên trên thiết bị khác không bị ảnh hưởng.
authRouter.post(
  '/logout',
  asyncHandler(async (req, res) => {
    await authService.logout(
      { accessToken: req.cookies?.[ACCESS_COOKIE], refreshToken: req.cookies?.[REFRESH_COOKIE] },
      clientOf(req),
    );
    clearSessionCookies(res);
    res.status(204).end();
  }),
);
