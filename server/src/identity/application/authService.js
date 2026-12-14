// Use case đăng nhập, 2FA, đổi mật khẩu, phiên (identity/application; M02).
//
// Chuyển từ routes/auth.js cũ. Khác ở chỗ:
//   - KHÔNG biết express: nhận dữ liệu thuần, trả kết quả thuần. Đặt cookie, header là việc của
//     present/http/authRoutes.js.
//   - KHÔNG gọi thẳng MySQL, argon2, JWT: gọi qua port (application/port/ports.js), được truyền vào
//     lúc nối ở identity/wiring.js.
//
// Luồng đăng nhập:
//   login       đúng mật khẩu, ĐÃ bật 2FA  → { next: 'TOTP', pre2faToken }      (chưa có phiên thật)
//   verifyTotp  đúng mã                   → { session, user }                  (phiên thật)
//   login       đúng mật khẩu, CHƯA bật 2FA → { next: 'SESSION', session, user } nhưng requireAuth chặn
//                                            mọi API nghiệp vụ tới khi thiết lập xong (SETUP_REQUIRED)
import { passwordProblems } from '@taskledger/shared';
import { appError, ERROR_KIND } from '../../platform/errors.js';
import { isActive, setupStatus } from '../domain/user.js';
import { lockState, lockedError, failureOutcome } from '../domain/lockout.js';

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

const badCredentials = () =>
  appError(ERROR_KIND.UNAUTHENTICATED, 'BAD_CREDENTIALS', 'Sai thông tin đăng nhập.');
const wrongTotpCode = kind => appError(kind, 'TOTP_INVALID', 'Mã xác thực không đúng hoặc đã được dùng.');
const totpAlreadyEnabled = () =>
  appError(ERROR_KIND.CONFLICT, 'TOTP_ALREADY_ENABLED', 'Xác thực 2 bước đã được bật cho tài khoản này.');
export const sessionExpired = () =>
  appError(
    ERROR_KIND.UNAUTHENTICATED,
    'SESSION_EXPIRED',
    'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.',
  );

const who = user => ({ userId: user.id, username: user.username });

/**
 * @param {object} deps
 * @param {import('./port/ports.js').UserRepository} deps.users
 * @param {import('./port/ports.js').SessionStore} deps.sessions
 * @param {import('./port/ports.js').AccessLog} deps.accessLog
 * @param {import('./port/ports.js').PasswordHasher} deps.passwords
 * @param {import('./port/ports.js').TokenService} deps.tokens
 * @param {import('./port/ports.js').TotpService} deps.totp
 */
export function makeAuthService({ users, sessions, accessLog, passwords, tokens, totp }) {
  /** Thử đăng nhập khi tài khoản đang bị khóa: ghi lại (kẻ tấn công vẫn đang dò) rồi báo khóa. */
  async function rejectLocked(user, state, client) {
    await accessLog.recordAccess('LOGIN_FAIL', { ...who(user), targetId: REASON.LOCKED }, client);
    throw lockedError(state);
  }

  /**
   * Kiểm lại khóa SAU khi bí mật (mật khẩu, mã 2FA) đã đúng, trước khi cấp gì. Trạng thái khóa đọc ở
   * đầu request có thể đã cũ khi nhiều lần đoán chạy song song (xem readLockFieldsAfterPendingFailures).
   */
  async function recheckLock(user, client) {
    const freshRow = await users.readLockFieldsAfterPendingFailures(user.id);
    const locked = freshRow ? lockState(freshRow) : null;
    if (locked) await rejectLocked(user, locked, client);
  }

  /**
   * Ghi nhận một lần sai (mật khẩu hoặc mã 2FA đều tính, mục 10.2): ghi nhật ký, tăng bộ đếm,
   * ghi thêm ACCOUNT_LOCKED / ACCOUNT_PERM_LOCKED nếu chính lần này làm khóa, rồi ném lỗi phù hợp.
   */
  async function failAttempt(user, event, reason, error, client) {
    await accessLog.recordAccess(event, { ...who(user), targetId: reason }, client);
    const stateAfter = await users.recordLoginFailure(user.id, row => failureOutcome(row));
    if (stateAfter?.justLocked) {
      await accessLog.recordAccess(
        stateAfter.permanent ? 'ACCOUNT_PERM_LOCKED' : 'ACCOUNT_LOCKED',
        who(user),
        client,
      );
    }
    // Lần sai thứ 5 làm khóa tài khoản: báo ngay để người dùng biết vì sao không đăng nhập được.
    if (stateAfter) throw lockedError(stateAfter);
    throw error;
  }

  /** Đăng nhập đầy đủ thành công: xóa bộ đếm sai, mở phiên mới (family refresh token mới). */
  async function startSession(user, client) {
    await users.resetLoginCounters(user.id);
    const session = await sessions.createSession(user.id);
    await accessLog.recordAccess('LOGIN_SUCCESS', who(user), client);
    return { session, user };
  }

  return {
    /** Bước 1: mật khẩu. */
    async login({ username, password }, client) {
      const user = await users.findByUsername(username);

      // Đang bị khóa: KHÔNG kiểm mật khẩu (để kẻ tấn công không dò tiếp được), báo thời gian còn lại.
      const locked = user ? lockState(user) : null;
      if (locked) await rejectLocked(user, locked, client);

      // Luôn chạy argon2, kể cả khi không có user, để thời gian phản hồi không tiết lộ username có tồn tại.
      const passwordOk = await passwords.verifyPassword(user?.password_hash, password);
      if (!user) {
        // Ghi tên đã gõ (cột username) để Quản trị viên thấy dò tên; KHÔNG ghi mật khẩu đã gõ.
        await accessLog.recordAccess('LOGIN_FAIL', { username, targetId: REASON.UNKNOWN_USER }, client);
        throw badCredentials();
      }
      if (!isActive(user)) {
        await accessLog.recordAccess('LOGIN_FAIL', { ...who(user), targetId: REASON.INACTIVE }, client);
        throw badCredentials();
      }
      if (!passwordOk) await failAttempt(user, 'LOGIN_FAIL', REASON.BAD_PASSWORD, badCredentials(), client);
      await recheckLock(user, client);

      if (user.totp_enabled) {
        // Chưa phải đăng nhập đầy đủ: chỉ cấp phiên tạm, chưa xóa bộ đếm sai.
        return { next: 'TOTP', pre2faToken: tokens.signPre2faToken(user.id, user.password_hash) };
      }
      // Chưa bật 2FA (lần đăng nhập đầu): cấp phiên nhưng requireAuth chặn tới khi thiết lập xong.
      return { next: 'SESSION', ...(await startSession(user, client)) };
    },

    /** Bước 2: mã 2FA. pre2faToken lấy từ cookie tạm của bước 1. */
    async verifyTotp({ pre2faToken, code }, client) {
      const userId = tokens.pre2faSubject(pre2faToken);
      const user = userId ? await users.findById(userId) : null;
      // Mật khẩu đã đổi kể từ bước 1 thì token tạm hết hiệu lực: phải nhập lại mật khẩu mới
      const tokenValid = user && tokens.verifyPre2faToken(pre2faToken, user.password_hash) === user.id;
      if (!tokenValid || !isActive(user) || !user.totp_enabled) {
        throw appError(
          ERROR_KIND.UNAUTHENTICATED,
          'PRE2FA_EXPIRED',
          'Phiên đăng nhập đã hết hạn. Vui lòng nhập lại mật khẩu.',
        );
      }
      const locked = lockState(user);
      if (locked) await rejectLocked(user, locked, client);

      if (!(await totp.verifyAndConsume(user, code))) {
        await failAttempt(user, 'TOTP_FAIL', REASON.LOGIN, wrongTotpCode(ERROR_KIND.UNAUTHENTICATED), client);
      }
      await recheckLock(user, client);
      return startSession(user, client);
    },

    /** Thiết lập 2FA lần đầu (US-02): sinh bí mật mới, trả mã QR. */
    async setupTotp({ userId, username }) {
      const secret = totp.newSecret();
      // Chỉ ghi được khi 2FA chưa bật: không ai thay được thiết bị 2FA của tài khoản đã kích hoạt.
      if (!(await users.setPendingTotpSecret(userId, totp.encryptSecret(secret, userId)))) {
        throw totpAlreadyEnabled();
      }
      return totp.provisioning(username, secret);
    },

    /** Kích hoạt 2FA sau một mã đúng: chứng minh người dùng đã quét QR thành công (US-02). */
    async enableTotp({ userId, code }, client) {
      const user = await users.findById(userId);
      if (user.totp_enabled) throw totpAlreadyEnabled();
      if (!user.totp_secret_enc) {
        throw appError(ERROR_KIND.INVALID, 'TOTP_NOT_SETUP', 'Hãy quét mã QR trước khi kích hoạt.');
      }
      if (!(await totp.verifyAndConsume(user, code))) {
        await accessLog.recordAccess('TOTP_FAIL', { ...who(user), targetId: REASON.ENABLE_2FA }, client);
        throw wrongTotpCode(ERROR_KIND.INVALID);
      }
      await users.enableTotp(user.id);
      return setupStatus({ ...user, totp_enabled: true });
    },

    /**
     * Đổi mật khẩu (M02-R08, US-02 bước 1). Sai mật khẩu cũ, sai mã là lỗi INVALID (400), không phải
     * 401: phiên vẫn hợp lệ, client không được hiểu nhầm thành hết phiên.
     */
    async changePassword({ userId, sessionId, oldPassword, newPassword, code }, client) {
      const user = await users.findById(userId);

      const locked = lockState(user);
      if (locked) await rejectLocked(user, locked, client);

      const problems = passwordProblems(newPassword, user.username);
      if (problems.length) {
        throw appError(ERROR_KIND.INVALID, 'WEAK_PASSWORD', 'Mật khẩu mới chưa đạt yêu cầu.', { problems });
      }
      // Đã bật 2FA thì bắt buộc có mã. Chưa bật (lần đầu, SC03 đổi mật khẩu tạm trước khi quét QR)
      // thì không thể có mã: chỉ cần mật khẩu cũ.
      if (user.totp_enabled && !code) {
        throw appError(ERROR_KIND.INVALID, 'TOTP_REQUIRED', 'Hãy nhập mã xác thực 2 bước.');
      }

      // Kẻ cắp được phiên có thể dùng chức năng này để dò mật khẩu: sai cũng tính vào bộ đếm khóa.
      if (!(await passwords.verifyPassword(user.password_hash, oldPassword))) {
        const wrongOldPassword = appError(
          ERROR_KIND.INVALID,
          'WRONG_PASSWORD',
          'Mật khẩu hiện tại không đúng.',
        );
        await failAttempt(user, 'LOGIN_FAIL', REASON.CHANGE_PASSWORD, wrongOldPassword, client);
      }
      if (user.totp_enabled && !(await totp.verifyAndConsume(user, code))) {
        await failAttempt(
          user,
          'TOTP_FAIL',
          REASON.CHANGE_PASSWORD,
          wrongTotpCode(ERROR_KIND.INVALID),
          client,
        );
      }
      await recheckLock(user, client);
      if (newPassword === oldPassword) {
        throw appError(ERROR_KIND.INVALID, 'PASSWORD_UNCHANGED', 'Mật khẩu mới phải khác mật khẩu hiện tại.');
      }

      await users.updatePassword(user.id, await passwords.hashPassword(newPassword));
      // Mọi thiết bị khác phải đăng nhập lại bằng mật khẩu mới; phiên đang dùng giữ nguyên.
      await sessions.endOtherSessions(user.id, sessionId);
      await accessLog.recordAccess('PASSWORD_CHANGED', who(user), client);
      return setupStatus({ ...user, must_change_password: false });
    },

    /** Người đang đăng nhập (đọc lại từ database). */
    getCurrentUser: userId => users.findById(userId),

    /**
     * Gia hạn phiên bằng refresh token (xoay vòng). Không cần access token còn hạn.
     * Ném SESSION_EXPIRED nếu không gia hạn được: present phải xóa cookie phiên.
     */
    async refreshSession(refreshToken, client) {
      const result = await sessions.rotateSession(refreshToken);
      if (result.status === 'REUSED') {
        // Bảng access_logs không có loại sự kiện riêng cho việc này: ghi LOGIN_FAIL kèm lý do
        const owner = await users.findById(result.userId);
        if (owner)
          await accessLog.recordAccess(
            'LOGIN_FAIL',
            { ...who(owner), targetId: REASON.REFRESH_REUSE },
            client,
          );
      }
      if (result.status !== 'OK') throw sessionExpired();

      const user = await users.findById(result.userId);
      if (!user || !isActive(user)) {
        // Tài khoản bị vô hiệu hóa/khóa hẳn trong lúc còn phiên: không gia hạn nữa
        await sessions.endAllSessions(result.userId);
        throw sessionExpired();
      }
      return { session: result, user };
    },

    /**
     * Đăng xuất phiên hiện tại. Access token có thể đã hết hạn (quá 15 phút không thao tác): khi đó
     * tìm phiên qua refresh token. Chỉ ghi nhật ký khi thật sự đóng một phiên đang mở.
     */
    async logout({ accessToken, refreshToken }, client) {
      const claims = tokens.verifyAccessToken(accessToken);
      const userId = await sessions.endSession({ ...claims, refresh: refreshToken });
      const user = userId ? await users.findById(userId) : null;
      if (user) await accessLog.recordAccess('LOGOUT', who(user), client);
    },

    /**
     * Ai đang gọi: kiểm access token, đọc lại user và kiểm phiên còn sống ở MỖI request, nên đăng xuất,
     * thu hồi phiên, vô hiệu hóa, đổi vai trò có tác dụng ngay, không chờ token 15 phút hết hạn.
     * @returns {{ user: UserRow, sessionId: string }}
     */
    async authenticate(accessToken) {
      const claims = tokens.verifyAccessToken(accessToken);
      const [user, alive] = claims
        ? await Promise.all([
            users.findById(claims.userId),
            sessions.isSessionAlive(claims.sid, claims.userId),
          ])
        : [];
      if (!user || !isActive(user) || !alive) {
        throw appError(
          ERROR_KIND.UNAUTHENTICATED,
          'UNAUTHENTICATED',
          'Bạn chưa đăng nhập hoặc phiên đã hết hạn.',
        );
      }
      return { user, sessionId: claims.sid };
    },
  };
}
