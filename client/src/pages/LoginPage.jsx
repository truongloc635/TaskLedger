// SC01 Đăng nhập và SC02 Nhập mã 2FA (M07-R03, M02).
//
// Luồng: POST /auth/login trả next = TOTP (đã bật 2FA, hiện SC02), SETUP (tài khoản mới, sang SC03),
// hoặc DONE. Sau SC02, server đặt cookie phiên thật; giao diện hỏi lại /auth/me rồi đi tiếp theo chốt
// chặn (SC03, SC04 hay vào ứng dụng).
//
// Lỗi đăng nhập luôn là một câu chung "Sai thông tin đăng nhập." (server trả), không nói sai tên hay sai
// mật khẩu: nói rõ thì kẻ tấn công dò được tên đăng nhập nào có thật.
import { useEffect, useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { api, apiErrorCode, apiErrorMessage } from '../api/client.js';
import { useSession, requiredGatePath, homePathFor } from '../session.jsx';
import { AuthShell } from './AuthShell.jsx';

const MAX_FAILED_ATTEMPTS = 5; // mục 10.2: sai 5 lần liên tiếp thì khóa 15 phút

/** Đếm ngược thời gian khóa còn lại (SC01: "thời gian khóa còn lại"). */
function useCountdown(initialSeconds) {
  const [secondsLeft, setSecondsLeft] = useState(initialSeconds);
  useEffect(() => setSecondsLeft(initialSeconds), [initialSeconds]);
  useEffect(() => {
    if (!secondsLeft) return undefined;
    const timer = setTimeout(() => setSecondsLeft(seconds => seconds - 1), 1000);
    return () => clearTimeout(timer);
  }, [secondsLeft]);
  return secondsLeft;
}

const formatCountdown = totalSeconds =>
  `${Math.floor(totalSeconds / 60)}:${String(totalSeconds % 60).padStart(2, '0')}`;

export function LoginPage() {
  const session = useSession();
  const navigate = useNavigate();
  const [stage, setStage] = useState('password'); // password (SC01) | totp (SC02)
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [lockSeconds, setLockSeconds] = useState(0);
  const [failedTotpCount, setFailedTotpCount] = useState(0);
  const [isBusy, setIsBusy] = useState(false);
  const lockSecondsLeft = useCountdown(lockSeconds);

  // Đã đăng nhập mà mở lại trang này thì đi thẳng tới chỗ phải tới.
  if (session.status === 'authenticated' && stage === 'password' && !isBusy) {
    return <Navigate to={requiredGatePath(session) ?? homePathFor(session.user)} replace />;
  }

  /** Đăng nhập xong (DONE hoặc SETUP): hỏi lại server rồi đi theo chốt chặn. */
  const finishLogin = async () => {
    const sessionData = await session.reloadSession();
    if (!sessionData) return;
    const gatePath = requiredGatePath({ status: 'authenticated', ...sessionData, isKeyUnlocked: false });
    navigate(gatePath ?? homePathFor(sessionData.user), { replace: true });
  };

  const showError = error => {
    setErrorMessage(apiErrorMessage(error));
    const errorCode = apiErrorCode(error);
    if (errorCode === 'ACCOUNT_LOCKED') setLockSeconds(error.response.data.error.retryAfterSec ?? 0);
    return errorCode;
  };

  const submitPassword = async event => {
    event.preventDefault();
    setErrorMessage('');
    if (!username.trim() || !password) return setErrorMessage('Nhập tên đăng nhập và mật khẩu.');
    setIsBusy(true);
    try {
      const { data } = await api.post('/auth/login', { username: username.trim(), password });
      setPassword(''); // không giữ mật khẩu trong bộ nhớ lâu hơn cần thiết
      if (data.next === 'TOTP') setStage('totp');
      else await finishLogin();
    } catch (error) {
      showError(error);
    } finally {
      setIsBusy(false);
    }
  };

  const submitTotp = async event => {
    event.preventDefault();
    setErrorMessage('');
    if (!/^\d{6}$/.test(totpCode)) return setErrorMessage('Mã gồm đúng 6 chữ số.');
    setIsBusy(true);
    try {
      await api.post('/auth/2fa/verify', { code: totpCode });
      await finishLogin();
    } catch (error) {
      setTotpCode('');
      const errorCode = showError(error);
      if (errorCode === 'TOTP_INVALID') setFailedTotpCount(count => count + 1);
      // Hết 5 phút của bước mật khẩu, hoặc bị khóa: quay lại nhập mật khẩu từ đầu.
      if (['PRE2FA_EXPIRED', 'ACCOUNT_LOCKED', 'ACCOUNT_PERM_LOCKED'].includes(errorCode))
        setStage('password');
    } finally {
      setIsBusy(false);
    }
  };

  const errorBox = errorMessage && (
    <div className="note bad" role="alert" style={{ marginTop: 12 }}>
      {errorMessage}
      {lockSecondsLeft > 0 && <div>Còn {formatCountdown(lockSecondsLeft)}.</div>}
    </div>
  );

  return (
    <AuthShell>
      {stage === 'password' ? (
        <form onSubmit={submitPassword} noValidate>
          <h1 style={{ fontSize: 30 }}>Đăng nhập</h1>
          <label className="f" htmlFor="login-username">
            Tên đăng nhập
          </label>
          <input
            id="login-username"
            value={username}
            onChange={event => setUsername(event.target.value)}
            autoComplete="username"
            autoFocus
          />
          <label className="f" htmlFor="login-password">
            Mật khẩu
          </label>
          <input
            id="login-password"
            type="password"
            value={password}
            onChange={event => setPassword(event.target.value)}
            autoComplete="current-password"
          />
          {errorBox}
          <button
            className="btn"
            style={{ width: '100%', marginTop: 16 }}
            disabled={isBusy || lockSecondsLeft > 0}
          >
            {isBusy ? 'Đang kiểm tra…' : 'Tiếp tục'}
          </button>
        </form>
      ) : (
        <form onSubmit={submitTotp} noValidate>
          <h1 style={{ fontSize: 30 }}>Xác thực 2 lớp</h1>
          <p className="muted" style={{ marginTop: 8 }}>
            Nhập mã 6 số trong ứng dụng Google Authenticator của <b>{username.trim()}</b>.
          </p>
          <input
            className="otp"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={totpCode}
            onChange={event => setTotpCode(event.target.value.replace(/\D/g, ''))}
            autoFocus
            aria-label="Mã 2FA"
          />
          <div className="small muted" style={{ marginTop: 6 }}>
            {failedTotpCount > 0
              ? `Đã sai ${failedTotpCount} lần. Sai ${MAX_FAILED_ATTEMPTS} lần liên tiếp (tính cả mật khẩu) thì tài khoản bị khóa 15 phút.`
              : `Sai ${MAX_FAILED_ATTEMPTS} lần liên tiếp thì tài khoản bị khóa 15 phút.`}
          </div>
          {errorBox}
          <div className="row" style={{ marginTop: 16 }}>
            <button
              type="button"
              className="btn ghost"
              onClick={() => {
                setStage('password');
                setErrorMessage('');
              }}
            >
              Quay lại
            </button>
            <button className="btn" style={{ flex: 1 }} disabled={isBusy}>
              {isBusy ? 'Đang kiểm tra…' : 'Xác nhận'}
            </button>
          </div>
        </form>
      )}
    </AuthShell>
  );
}
