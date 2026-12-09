// Router /api/v1/auth (gói M02).
// GĐ2: tách lớp, validate bằng zod, chống dò username qua thời gian phản hồi, logout.
// GĐ3: khóa tài khoản khi sai nhiều lần (mục 10.2, M02-R03).
// GĐ4: đăng nhập 2 bước bằng TOTP, thiết lập 2FA lần đầu (M02-R04, R07).
// GĐ5: refresh token xoay vòng, phát hiện dùng lại, đăng xuất thu hồi phiên (M02-R05).
// GĐ6: giới hạn 10 request/phút/IP cho login và 2fa/verify (M02-R15). CSRF kiểm ở app.js.
// GĐ7: ghi nhật ký truy cập đồng bộ trước khi trả response (M02-R14).
// GĐ8: đổi mật khẩu theo chính sách, cần mật khẩu cũ và mã 2FA (M02-R08).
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
import { requireSession, asyncHandler, httpError, logAccess } from '../auth/index.js';
import { verifyPassword, hashPassword } from '../auth/password.js';
import { passwordProblems } from '@taskledger/shared';
import { signPre2faToken, verifyPre2faToken, pre2faSubject, verifyAccessToken } from '../auth/tokens.js';
import {
  ACCESS_COOKIE,
  PRE2FA_COOKIE,
  REFRESH_COOKIE,
  setPre2faCookie,
  clearPre2faCookie,
  setSessionCookies,
  clearSessionCookies,
} from '../auth/cookies.js';
import {
  createSession,
  rotateSession,
  endSession,
  endAllSessions,
  endOtherSessions,
} from '../auth/session.js';
import { loginLimiter, totpVerifyLimiter, changePasswordLimiter } from '../auth/rateLimit.js';
import { CSRF_COOKIE } from '../auth/csrf.js';
import { loginSchema, totpCodeSchema, changePasswordSchema } from '../auth/schemas.js';
import { lockState, lockedError, recordFailure, resetCounters, confirmLockState } from '../auth/lockout.js';
import { padTo } from '../auth/timing.js';
import { newSecret, encryptSecret, provisioning, verifyAndConsume } from '../auth/totp.js';
import {
  findByUsername,
  findById,
  toPublicUser,
  setupStatus,
  setPendingTotpSecret,
  enableTotp,
  updatePassword,
} from '../db/users.js';

export const authRouter = Router();

const badCredentials = () => httpError(401, 'BAD_CREDENTIALS', 'Sai thông tin đăng nhập.');

/** Trả 423 kèm header Retry-After (chuẩn HTTP) khi tài khoản đang bị khóa. */
function throwLocked(res, state) {
  if (state.retryAfterSec) res.set('Retry-After', String(state.retryAfterSec));
  throw lockedError(state);
}

// Mã lý do ghi vào cột target của nhật ký (hằng số trong code, không bao giờ là dữ liệu người dùng gửi)
const REASON = Object.freeze({
  UNKNOWN_USER: 'UNKNOWN_USER',
  BAD_PASSWORD: 'BAD_PASSWORD',
  INACTIVE: 'ACCOUNT_INACTIVE',
  LOCKED: 'ACCOUNT_LOCKED',
  LOGIN: 'LOGIN',
  ENABLE_2FA: 'ENABLE_2FA',
  CHANGE_PASSWORD: 'CHANGE_PASSWORD',
  REFRESH_REUSE: 'REFRESH_TOKEN_REUSE',
});

const who = user => ({ userId: user.id, username: user.username });

/** Thử đăng nhập khi tài khoản đang bị khóa: ghi lại (kẻ tấn công vẫn đang dò) rồi trả 423. */
async function rejectLocked(req, res, user, state) {
  await logAccess('LOGIN_FAIL', { ...who(user), targetId: REASON.LOCKED }, req);
  throwLocked(res, state);
}

/**
 * Kiểm lại khóa SAU khi bí mật (mật khẩu, mã 2FA) đã đúng, trước khi cấp gì.
 * Trạng thái khóa kiểm ở đầu request có thể đã cũ: kẻ tấn công gửi hàng loạt lần đoán song song
 * (từ nhiều IP để né giới hạn tần suất) thì mọi request đều qua bước kiểm đầu trước khi lần sai thứ
 * 5 kịp ghi. Không kiểm lại thì lần đoán trúng vẫn vào được dù tài khoản đã khóa giữa chừng, tức là
 * mỗi đợt thử được hàng chục mật khẩu thay vì 5.
 */
async function recheckLock(req, res, user) {
  const locked = await confirmLockState(user.id);
  if (locked) await rejectLocked(req, res, user, locked);
}

/**
 * Ghi nhận một lần sai (mật khẩu hoặc mã 2FA đều tính, mục 10.2): ghi nhật ký, tăng bộ đếm,
 * ghi thêm ACCOUNT_LOCKED / ACCOUNT_PERM_LOCKED nếu chính lần này làm khóa, rồi ném lỗi phù hợp.
 */
async function failAttempt(req, res, user, event, reason, error) {
  await logAccess(event, { ...who(user), targetId: reason }, req);
  const nowLocked = await recordFailure(user.id);
  if (nowLocked?.justLocked) {
    await logAccess(nowLocked.permanent ? 'ACCOUNT_PERM_LOCKED' : 'ACCOUNT_LOCKED', who(user), req);
  }
  // Lần sai thứ 5 làm khóa tài khoản: báo ngay để người dùng biết vì sao không đăng nhập được.
  if (nowLocked) throwLocked(res, nowLocked);
  throw error;
}

/** Đăng nhập đầy đủ thành công: xóa bộ đếm sai, mở phiên mới (family refresh token mới). */
async function startSession(req, res, user) {
  await resetCounters(user.id);
  setSessionCookies(res, await createSession(user.id));
  await logAccess('LOGIN_SUCCESS', who(user), req);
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
      await passwordStep(req, res, username, password);
    } catch (err) {
      // Mọi lần thất bại về thông tin đăng nhập (401, 423) đều trả sau cùng một thời gian tối thiểu
      if (err.status === 401 || err.status === 423) await padTo(startedAt);
      throw err;
    }
  }),
);

async function passwordStep(req, res, username, password) {
  const user = await findByUsername(username);

  // Đang bị khóa: KHÔNG kiểm mật khẩu (để kẻ tấn công không dò tiếp được), trả thời gian còn lại.
  const locked = user && lockState(user);
  if (locked) await rejectLocked(req, res, user, locked);

  // Luôn chạy argon2, kể cả khi không có user (verifyPassword dùng hash giả), để thời gian
  // phản hồi không tiết lộ username có tồn tại hay không.
  const passwordOk = await verifyPassword(user?.password_hash, password);
  if (!user) {
    // Ghi tên đã gõ (cột username) để Quản trị viên thấy dò tên; KHÔNG ghi mật khẩu đã gõ.
    await logAccess('LOGIN_FAIL', { username, targetId: REASON.UNKNOWN_USER }, req);
    throw badCredentials();
  }
  if (user.status !== 'ACTIVE') {
    await logAccess('LOGIN_FAIL', { ...who(user), targetId: REASON.INACTIVE }, req);
    throw badCredentials();
  }
  if (!passwordOk) await failAttempt(req, res, user, 'LOGIN_FAIL', REASON.BAD_PASSWORD, badCredentials());
  await recheckLock(req, res, user);

  if (user.totp_enabled) {
    // Chưa phải đăng nhập đầy đủ: chỉ cấp phiên tạm, chưa xóa bộ đếm sai.
    setPre2faCookie(res, signPre2faToken(user.id, user.password_hash));
    return res.json({ next: 'TOTP' });
  }
  // Chưa bật 2FA (lần đăng nhập đầu): cấp phiên nhưng requireAuth chặn tới khi thiết lập xong.
  await startSession(req, res, user);
}

// ---------- Bước 2: mã 2FA ----------

authRouter.post(
  '/2fa/verify',
  totpVerifyLimiter,
  asyncHandler(async (req, res) => {
    const { code } = totpCodeSchema.parse(req.body);
    const token = req.cookies?.[PRE2FA_COOKIE];
    const userId = pre2faSubject(token);
    const user = userId && (await findById(userId));
    // Mật khẩu đã đổi kể từ bước 1 thì token tạm hết hiệu lực: phải nhập lại mật khẩu mới
    const valid = user && verifyPre2faToken(token, user.password_hash) === user.id;
    if (!valid || user.status !== 'ACTIVE' || !user.totp_enabled) {
      throw httpError(401, 'PRE2FA_EXPIRED', 'Phiên đăng nhập đã hết hạn. Vui lòng nhập lại mật khẩu.');
    }
    const locked = lockState(user);
    if (locked) await rejectLocked(req, res, user, locked);

    if (!(await verifyAndConsume(user, code))) {
      await failAttempt(
        req,
        res,
        user,
        'TOTP_FAIL',
        REASON.LOGIN,
        httpError(401, 'TOTP_INVALID', 'Mã xác thực không đúng hoặc đã được dùng.'),
      );
    }
    await recheckLock(req, res, user);
    clearPre2faCookie(res);
    await startSession(req, res, user);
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
      await logAccess('TOTP_FAIL', { ...who(user), targetId: REASON.ENABLE_2FA }, req);
      throw httpError(400, 'TOTP_INVALID', 'Mã xác thực không đúng hoặc đã được dùng.');
    }
    await enableTotp(user.id);
    res.json({ setup: setupStatus({ ...user, totp_enabled: true }) });
  }),
);

// ---------- Đổi mật khẩu (M02-R08, US-02 bước 1) ----------

// Dùng mã 400 (không phải 401) cho sai mật khẩu cũ / sai mã: phiên vẫn hợp lệ, client không được
// hiểu nhầm thành hết phiên rồi chuyển về trang đăng nhập.
const wrongOldPassword = () => httpError(400, 'WRONG_PASSWORD', 'Mật khẩu hiện tại không đúng.');
const wrongCode = () => httpError(400, 'TOTP_INVALID', 'Mã xác thực không đúng hoặc đã được dùng.');

authRouter.post(
  '/password',
  changePasswordLimiter,
  requireSession, // được gọi cả khi chưa xong thiết lập: đây chính là bước đổi mật khẩu tạm
  asyncHandler(async (req, res) => {
    const { oldPassword, newPassword, code } = changePasswordSchema.parse(req.body);
    const user = await findById(req.user.id);

    const locked = lockState(user);
    if (locked) await rejectLocked(req, res, user, locked);

    const problems = passwordProblems(newPassword, user.username);
    if (problems.length) {
      throw httpError(400, 'WEAK_PASSWORD', 'Mật khẩu mới chưa đạt yêu cầu.', { problems });
    }
    // Đã bật 2FA thì bắt buộc có mã. Chưa bật (lần đầu, SC03 đổi mật khẩu tạm trước khi quét QR)
    // thì không thể có mã: chỉ cần mật khẩu cũ.
    if (user.totp_enabled && !code) {
      throw httpError(400, 'TOTP_REQUIRED', 'Hãy nhập mã xác thực 2 bước.');
    }

    // Kẻ cắp được phiên có thể dùng endpoint này để dò mật khẩu: sai cũng tính vào bộ đếm khóa.
    if (!(await verifyPassword(user.password_hash, oldPassword))) {
      await failAttempt(req, res, user, 'LOGIN_FAIL', REASON.CHANGE_PASSWORD, wrongOldPassword());
    }
    if (user.totp_enabled && !(await verifyAndConsume(user, code))) {
      await failAttempt(req, res, user, 'TOTP_FAIL', REASON.CHANGE_PASSWORD, wrongCode());
    }
    await recheckLock(req, res, user);
    if (newPassword === oldPassword) {
      throw httpError(400, 'PASSWORD_UNCHANGED', 'Mật khẩu mới phải khác mật khẩu hiện tại.');
    }

    await updatePassword(user.id, await hashPassword(newPassword));
    // Mọi thiết bị khác phải đăng nhập lại bằng mật khẩu mới; phiên đang dùng giữ nguyên.
    await endOtherSessions(user.id, req.sessionId);
    await logAccess('PASSWORD_CHANGED', who(user), req);
    res.json({ setup: setupStatus({ ...user, must_change_password: false }) });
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
    if (result.status === 'REUSED') {
      // Bảng access_logs không có loại sự kiện riêng cho việc này: ghi LOGIN_FAIL kèm lý do
      const owner = await findById(result.userId);
      if (owner) await logAccess('LOGIN_FAIL', { ...who(owner), targetId: REASON.REFRESH_REUSE }, req);
    }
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
authRouter.post(
  '/logout',
  asyncHandler(async (req, res) => {
    // Access token có thể đã hết hạn (quá 15 phút không thao tác): khi đó tìm phiên qua refresh token.
    const claims = verifyAccessToken(req.cookies?.[ACCESS_COOKIE]);
    const userId = await endSession({ ...claims, refresh: req.cookies?.[REFRESH_COOKIE] });
    // Chỉ ghi khi thật sự đóng một phiên (gọi logout lúc đã hết phiên thì không có gì để ghi)
    const user = userId && (await findById(userId));
    if (user) await logAccess('LOGOUT', who(user), req);
    clearSessionCookies(res);
    res.status(204).end();
  }),
);
