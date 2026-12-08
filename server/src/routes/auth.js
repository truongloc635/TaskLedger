// Router /api/v1/auth (gói M02).
// GĐ2: tách lớp, validate bằng zod, chống dò username qua thời gian phản hồi, logout.
// GĐ3: khóa tài khoản khi sai nhiều lần (mục 10.2, M02-R03).
// GĐ4: đăng nhập 2 bước bằng TOTP, thiết lập 2FA lần đầu (M02-R04, R07).
// GĐ5: refresh token xoay vòng, phát hiện dùng lại, đăng xuất thu hồi phiên (M02-R05).
// GĐ6: giới hạn 10 request/phút/IP cho login và 2fa/verify (M02-R15). CSRF kiểm ở app.js.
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
import { Router } from 'express';
import { requireSession, asyncHandler, httpError } from '../auth/index.js';
import { verifyPassword } from '../auth/password.js';
import { signPre2faToken, verifyPre2faToken, verifyAccessToken } from '../auth/tokens.js';
import {
  ACCESS_COOKIE,
  PRE2FA_COOKIE,
  REFRESH_COOKIE,
  setPre2faCookie,
  clearPre2faCookie,
  setSessionCookies,
  clearSessionCookies,
} from '../auth/cookies.js';
import { createSession, rotateSession, endSession, endAllSessions } from '../auth/session.js';
import { loginLimiter, totpVerifyLimiter } from '../auth/rateLimit.js';
import { CSRF_COOKIE } from '../auth/csrf.js';
import { loginSchema, totpCodeSchema } from '../auth/schemas.js';
import { lockState, lockedError, recordFailure, resetCounters } from '../auth/lockout.js';
import { padTo } from '../auth/timing.js';
import { newSecret, encryptSecret, provisioning, verifyAndConsume } from '../auth/totp.js';
import {
  findByUsername,
  findById,
  toPublicUser,
  setupStatus,
  setPendingTotpSecret,
  enableTotp,
} from '../db/users.js';

export const authRouter = Router();

const badCredentials = () => httpError(401, 'BAD_CREDENTIALS', 'Sai thông tin đăng nhập.');

/** Trả 423 kèm header Retry-After (chuẩn HTTP) khi tài khoản đang bị khóa. */
function throwLocked(res, state) {
  if (state.retryAfterSec) res.set('Retry-After', String(state.retryAfterSec));
  throw lockedError(state);
}

/** Ghi nhận một lần sai (mật khẩu hoặc mã 2FA đều tính, mục 10.2) rồi ném lỗi phù hợp. */
async function failAttempt(res, userId, error) {
  const nowLocked = await recordFailure(userId);
  // Lần sai thứ 5 làm khóa tài khoản: báo ngay để người dùng biết vì sao không đăng nhập được.
  if (nowLocked) throwLocked(res, nowLocked);
  throw error;
}

/** Đăng nhập đầy đủ thành công: xóa bộ đếm sai, mở phiên mới (family refresh token mới). */
async function startSession(res, user) {
  await resetCounters(user.id);
  setSessionCookies(res, await createSession(user.id));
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
    try {
      await passwordStep(username, password, res);
    } catch (err) {
      // Mọi lần thất bại về thông tin đăng nhập (401, 423) đều trả sau cùng một thời gian tối thiểu
      if (err.status === 401 || err.status === 423) await padTo(startedAt);
      throw err;
    }
  }),
);

async function passwordStep(username, password, res) {
  const user = await findByUsername(username);

  // Đang bị khóa: KHÔNG kiểm mật khẩu (để kẻ tấn công không dò tiếp được), trả thời gian còn lại.
  const locked = user && lockState(user);
  if (locked) throwLocked(res, locked);

  // Luôn chạy argon2, kể cả khi không có user (verifyPassword dùng hash giả), để thời gian
  // phản hồi không tiết lộ username có tồn tại hay không.
  const passwordOk = await verifyPassword(user?.password_hash, password);
  if (!user || user.status !== 'ACTIVE') throw badCredentials();
  if (!passwordOk) await failAttempt(res, user.id, badCredentials());

  if (user.totp_enabled) {
    // Chưa phải đăng nhập đầy đủ: chỉ cấp phiên tạm, chưa xóa bộ đếm sai.
    setPre2faCookie(res, signPre2faToken(user.id));
    return res.json({ next: 'TOTP' });
  }
  // Chưa bật 2FA (lần đăng nhập đầu): cấp phiên nhưng requireAuth chặn tới khi thiết lập xong.
  await startSession(res, user);
}

// ---------- Bước 2: mã 2FA ----------

authRouter.post(
  '/2fa/verify',
  totpVerifyLimiter,
  asyncHandler(async (req, res) => {
    const { code } = totpCodeSchema.parse(req.body);
    const userId = verifyPre2faToken(req.cookies?.[PRE2FA_COOKIE]);
    const user = userId && (await findById(userId));
    if (!user || user.status !== 'ACTIVE' || !user.totp_enabled) {
      throw httpError(401, 'PRE2FA_EXPIRED', 'Phiên đăng nhập đã hết hạn. Vui lòng nhập lại mật khẩu.');
    }
    const locked = lockState(user);
    if (locked) throwLocked(res, locked);

    if (!(await verifyAndConsume(user, code))) {
      await failAttempt(
        res,
        user.id,
        httpError(401, 'TOTP_INVALID', 'Mã xác thực không đúng hoặc đã được dùng.'),
      );
    }
    clearPre2faCookie(res);
    await startSession(res, user);
  }),
);

// ---------- Thiết lập 2FA lần đầu (US-02) ----------

authRouter.post(
  '/2fa/setup',
  requireSession,
  asyncHandler(async (req, res) => {
    const secret = newSecret();
    // Chỉ ghi được khi 2FA chưa bật: không ai thay được thiết bị 2FA của tài khoản đã kích hoạt.
    if (!(await setPendingTotpSecret(req.user.id, encryptSecret(secret, req.user.id)))) {
      throw httpError(409, 'TOTP_ALREADY_ENABLED', 'Xác thực 2 bước đã được bật cho tài khoản này.');
    }
    res.json(await provisioning(req.user.username, secret));
  }),
);

authRouter.post(
  '/2fa/enable',
  requireSession,
  asyncHandler(async (req, res) => {
    const { code } = totpCodeSchema.parse(req.body);
    const user = await findById(req.user.id);
    if (user.totp_enabled) {
      throw httpError(409, 'TOTP_ALREADY_ENABLED', 'Xác thực 2 bước đã được bật cho tài khoản này.');
    }
    if (!user.totp_secret_enc) {
      throw httpError(400, 'TOTP_NOT_SETUP', 'Hãy quét mã QR trước khi kích hoạt.');
    }
    // Chỉ kích hoạt sau một mã đúng: chứng minh người dùng đã quét QR thành công (US-02).
    if (!(await verifyAndConsume(user, code))) {
      throw httpError(400, 'TOTP_INVALID', 'Mã xác thực không đúng hoặc đã được dùng.');
    }
    await enableTotp(user.id);
    res.json({ setup: setupStatus({ ...user, totp_enabled: true }) });
  }),
);

// ---------- Phiên ----------

authRouter.get(
  '/me',
  requireSession,
  asyncHandler(async (req, res) => {
    const user = await findById(req.user.id);
    res.json({ user: toPublicUser(user), setup: setupStatus(user) });
  }),
);

const sessionExpired = () =>
  httpError(401, 'SESSION_EXPIRED', 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.');

// Không cần access token còn hạn (thường gọi đúng lúc nó vừa hết hạn); chỉ cần refresh token.
authRouter.post(
  '/refresh',
  asyncHandler(async (req, res) => {
    const result = await rotateSession(req.cookies?.[REFRESH_COOKIE]);
    // GĐ7 ghi nhật ký REFRESH_REUSE khi status = 'REUSED'
    if (result.status !== 'OK') {
      clearSessionCookies(res);
      throw sessionExpired();
    }
    const user = await findById(result.userId);
    if (!user || user.status !== 'ACTIVE') {
      // Tài khoản bị vô hiệu hóa/khóa hẳn trong lúc còn phiên: không gia hạn nữa
      await endAllSessions(result.userId);
      clearSessionCookies(res);
      throw sessionExpired();
    }
    // Middleware csrf đã kiểm cookie csrf khớp header: giữ nguyên giá trị, chỉ gia hạn
    setSessionCookies(res, result, req.cookies[CSRF_COOKIE]);
    res.json({ user: toPublicUser(user), setup: setupStatus(user) });
  }),
);

// Đăng xuất luôn trả 204, kể cả khi đã hết phiên. Thu hồi phiên hiện tại ở DB: access token và
// refresh token của phiên này hết dùng được ngay. Phiên trên thiết bị khác không bị ảnh hưởng.
// GĐ7 ghi nhật ký LOGOUT.
authRouter.post(
  '/logout',
  asyncHandler(async (req, res) => {
    // Access token có thể đã hết hạn (quá 15 phút không thao tác): khi đó tìm phiên qua refresh token.
    const sid = verifyAccessToken(req.cookies?.[ACCESS_COOKIE])?.sid;
    await endSession({ sid, refresh: req.cookies?.[REFRESH_COOKIE] });
    clearSessionCookies(res);
    res.status(204).end();
  }),
);
