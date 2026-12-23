// SC01 Đăng nhập và SC02 Nhập mã 2FA (M07-R03, M02). Giao diện 2.0: theo bản mẫu mới sc_01, sc_02.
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
import { AuthShell, AuthError } from './AuthShell.jsx';
import { Icon } from '../components/Icon.jsx';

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
  const [isPasswordVisible, setIsPasswordVisible] = useState(false);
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

  // Đồng hồ khóa tạm hiện bên phải hộp lỗi, như bản mẫu ("Khóa tạm: 14:32").
  const lockBadge = lockSecondsLeft > 0 && (
    <span className="shrink-0 rounded-full border border-crimson-border bg-surface px-sm py-xs font-mono text-mono-sm tabular-nums text-crimson-dark">
      Còn {formatCountdown(lockSecondsLeft)}.
    </span>
  );
  const errorBox = <AuthError message={errorMessage} extra={lockBadge} />;

  if (stage === 'password') {
    return (
      <AuthShell>
        <header className="flex flex-col gap-xs">
          <p className="font-label text-label-md uppercase tracking-wider text-emerald-dark">
            Chào mừng trở lại
          </p>
          <h1 className="font-headline text-headline-lg text-on-surface">Đăng nhập</h1>
        </header>
        {errorBox}
        <form onSubmit={submitPassword} noValidate className="flex flex-col gap-lg">
          <div className="flex flex-col gap-xs">
            <label className="field-label" htmlFor="login-username">
              Tên đăng nhập
            </label>
            <div className="relative flex items-center">
              <Icon
                name="person"
                className="pointer-events-none absolute left-md text-headline-md text-on-surface-secondary"
              />
              <input
                id="login-username"
                className="input-field pl-2xl pr-md"
                value={username}
                onChange={event => setUsername(event.target.value)}
                autoComplete="username"
                autoFocus
              />
            </div>
          </div>
          <div className="flex flex-col gap-xs">
            <label className="field-label" htmlFor="login-password">
              Mật khẩu
            </label>
            <div className="relative flex items-center">
              <Icon
                name="lock"
                className="pointer-events-none absolute left-md text-headline-md text-on-surface-secondary"
              />
              <input
                id="login-password"
                className="input-field pl-2xl pr-2xl"
                type={isPasswordVisible ? 'text' : 'password'}
                value={password}
                onChange={event => setPassword(event.target.value)}
                autoComplete="current-password"
              />
              <button
                type="button"
                onClick={() => setIsPasswordVisible(visible => !visible)}
                aria-label={isPasswordVisible ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                className="absolute right-sm rounded p-xs text-on-surface-secondary transition-colors hover:text-on-surface"
              >
                <Icon
                  name={isPasswordVisible ? 'visibility_off' : 'visibility'}
                  className="text-headline-md"
                />
              </button>
            </div>
          </div>
          <button className="btn-primary w-full" disabled={isBusy || lockSecondsLeft > 0}>
            {isBusy ? 'Đang kiểm tra…' : 'Tiếp tục'}
            {!isBusy && <Icon name="arrow_forward" className="text-headline-md" />}
          </button>
        </form>
        <footer className="flex items-center justify-center gap-xs border-t border-outline pt-md text-on-surface-secondary">
          <Icon name="lock" className="text-body-md" />
          <span className="font-label text-label-md">Kết nối bảo mật HTTPS · Yêu cầu xác thực 2 lớp</span>
        </footer>
      </AuthShell>
    );
  }

  return (
    <AuthShell>
      <header className="flex flex-col items-center gap-md text-center">
        <span className="inline-flex h-14 w-14 items-center justify-center rounded-full border border-emerald-border bg-emerald-surface text-emerald-dark">
          <Icon name="shield_lock" filled className="text-headline-lg" />
        </span>
        <div className="flex flex-col gap-xs">
          <h1 className="font-headline text-headline-lg text-on-surface">Xác thực 2 lớp</h1>
          <p className="text-pretty font-body text-body-md text-on-surface-secondary">
            Nhập mã 6 số trong ứng dụng Google Authenticator của{' '}
            <b className="font-title text-on-surface">{username.trim()}</b>.
          </p>
        </div>
      </header>
      <form onSubmit={submitTotp} noValidate className="flex flex-col gap-xl">
        {/* Một ô nhập 6 số (không tách 6 ô như bản mẫu): dán mã từ ứng dụng hay để trình duyệt tự điền
            (autocomplete one-time-code) đều chạy đúng, tách ô thì phải tự xử lý chuyển ô, dán, xóa lùi. */}
        <input
          className="h-14 w-full rounded border border-outline-strong bg-surface-canvas text-center font-mono text-headline-lg tracking-[0.5em] text-on-surface tabular-nums focus:border-emerald-dark focus:ring-2 focus:ring-emerald-dark"
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={6}
          value={totpCode}
          onChange={event => setTotpCode(event.target.value.replace(/\D/g, ''))}
          autoFocus
          aria-label="Mã 2FA"
        />
        <div className="flex items-center gap-sm rounded-sm border border-outline bg-surface-subtle px-md py-sm">
          <Icon name="info" className="shrink-0 text-headline-md text-on-surface-secondary" />
          <p className="font-body text-body-sm text-on-surface-secondary">
            {failedTotpCount > 0
              ? `Đã sai ${failedTotpCount} lần. Sai ${MAX_FAILED_ATTEMPTS} lần liên tiếp (tính cả mật khẩu) thì tài khoản bị khóa 15 phút.`
              : `Sai ${MAX_FAILED_ATTEMPTS} lần liên tiếp thì tài khoản bị khóa 15 phút.`}
          </p>
        </div>
        {errorBox}
        <div className="grid grid-cols-2 gap-md">
          <button
            type="button"
            className="btn-secondary"
            onClick={() => {
              setStage('password');
              setErrorMessage('');
            }}
          >
            <Icon name="arrow_back" className="text-headline-md" />
            Quay lại
          </button>
          <button className="btn-primary" disabled={isBusy}>
            {isBusy ? 'Đang kiểm tra…' : 'Xác nhận'}
          </button>
        </div>
      </form>
    </AuthShell>
  );
}
