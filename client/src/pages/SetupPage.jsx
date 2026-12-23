// SC03 Thiết lập lần đầu (M07-R03, R04, US-02): 3 bước, làm lần lượt, mỗi bước xong mới mở bước sau.
//   Bước 1  đổi mật khẩu tạm (Quản trị viên cấp) thành mật khẩu của mình
//   Bước 2  quét QR bằng Google Authenticator, nhập một mã đúng để bật 2FA
//   Bước 3  (Lãnh đạo, Nhân viên) đặt mật khẩu khóa, sinh cặp khóa ECDH ngay trong trình duyệt (M06).
//           A GĐ9: bản bọc khóa bí mật cất trên CHÍNH thiết bị này, server chỉ nhận khóa công khai.
// Bước hiện tại suy ra từ dữ liệu server (setup, hasKeys), không lưu ở trình duyệt: tải lại trang giữa
// chừng thì vẫn mở đúng bước còn thiếu.
// Giao diện 2.0: theo bản mẫu sc_03 (thanh tiến trình 3 bước, danh sách quy tắc mật khẩu 2 cột).
import { useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { passwordProblems, PASSWORD_RULES } from '@taskledger/shared';
import { api, apiErrorMessage } from '../api/client.js';
import { generateUserKeys, unlockUserKeys, keyStore } from '../crypto/index.js';
import { saveDeviceKeys, forgetDeviceKeys } from '../deviceKeys.js';
import { useSession, needsEncryptionKeys, isSetupComplete, homePathFor } from '../session.jsx';
import { AuthShell, AuthError } from './AuthShell.jsx';
import { Icon } from '../components/Icon.jsx';

/** Mật khẩu khóa tối thiểu 12 ký tự: nó bảo vệ khóa bí mật khỏi bị đoán offline nếu server bị lộ. */
export const MIN_PASSPHRASE_LENGTH = 12;

const STEP_LABELS = ['Mật khẩu', 'Bảo mật 2FA', 'Khóa thiết bị'];

/**
 * Thanh tiến trình trên cùng: bước xong có dấu tích, bước đang làm tô navy, bước sau xám. Chỉ để xem,
 * không bấm nhảy bước được (bước nào mở là do server quyết, xem đầu file).
 */
function StepProgress({ currentStep, totalSteps }) {
  return (
    // Viết đủ tên class (không ghép chuỗi `grid-cols-${n}`): Tailwind chỉ sinh CSS cho class nó đọc thấy
    // nguyên văn trong code.
    <ol
      aria-label="Tiến trình thiết lập tài khoản"
      className={`grid gap-sm ${totalSteps === 3 ? 'grid-cols-3' : 'grid-cols-2'}`}
    >
      {STEP_LABELS.slice(0, totalSteps).map((label, index) => {
        const stepNumber = index + 1;
        const isDone = stepNumber < currentStep;
        const isCurrent = stepNumber === currentStep;
        return (
          <li
            key={label}
            aria-current={isCurrent ? 'step' : undefined}
            className={`flex items-center gap-xs rounded px-sm py-sm ${
              isCurrent
                ? 'bg-primary text-on-primary'
                : isDone
                  ? 'border border-emerald-border bg-emerald-surface text-emerald-dark'
                  : 'border border-outline bg-surface-subtle text-on-surface-secondary'
            }`}
          >
            <span
              className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full font-label text-label-sm ${
                isCurrent ? 'bg-surface text-primary' : 'border border-outline bg-surface'
              }`}
            >
              {isDone ? <Icon name="check" className="text-label-md" /> : stepNumber}
            </span>
            <span className="truncate font-label text-label-md">{label}</span>
          </li>
        );
      })}
    </ol>
  );
}

function StepHeader({ stepNumber, totalSteps, title, children }) {
  return (
    <>
      <StepProgress currentStep={stepNumber} totalSteps={totalSteps} />
      <header className="flex flex-col gap-xs">
        <p className="font-label text-label-md text-on-surface-secondary">
          Bước {stepNumber}/{totalSteps}
        </p>
        <h1 className="font-headline text-headline-md text-on-surface">{title}</h1>
        {children && <p className="font-body text-body-sm text-on-surface-secondary">{children}</p>}
      </header>
    </>
  );
}

const ErrorNote = ({ message }) => <AuthError message={message} />;

/** Một ô nhập có nhãn, dùng cho mọi ô mật khẩu ở SC03. */
function Field({ id, label, hint, children }) {
  return (
    <div className="flex flex-col gap-xs">
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      {children}
      {hint && <p className="font-body text-body-sm text-on-surface-secondary">{hint}</p>}
    </div>
  );
}

/**
 * Thanh độ mạnh 4 vạch như bản mẫu: tô theo tỉ lệ quy tắc đã đạt. Chỉ để người dùng thấy tiến độ, quyết
 * định đạt hay không vẫn là passwordProblems (giống hệt server kiểm).
 */
function StrengthBar({ passedCount, totalCount }) {
  const filledBars = totalCount ? Math.round((passedCount / totalCount) * 4) : 0;
  const strengthLabel = ['Chưa nhập', 'Yếu', 'Trung bình', 'Khá', 'Mạnh'][filledBars];
  return (
    <div className="flex flex-col gap-xs">
      <div className="grid grid-cols-4 gap-xs" aria-hidden="true">
        {[1, 2, 3, 4].map(barNumber => (
          <span
            key={barNumber}
            className={`h-1.5 rounded-full ${barNumber <= filledBars ? 'bg-emerald-dark' : 'bg-outline'}`}
          />
        ))}
      </div>
      <span className="font-label text-label-md text-emerald-dark">Độ mạnh: {strengthLabel}</span>
    </div>
  );
}

/** Bước 1: đổi mật khẩu tạm. Chưa bật 2FA nên server không đòi mã. */
/**
 * Bước 1. needsTotpCode: tài khoản ĐÃ bật 2FA từ trước, tức là Quản trị viên vừa cấp lại mật khẩu tạm
 * cho một tài khoản cũ (cấp lại mật khẩu không tắt 2FA). Khi đó server bắt buộc kèm mã 2FA lúc đổi mật
 * khẩu (POST /auth/password trả 400 TOTP_REQUIRED nếu thiếu), nên form phải có ô nhập mã. Tài khoản mới
 * tạo thì chưa có 2FA (bước 2 mới bật), không hiện ô này.
 */
function ChangeTemporaryPasswordStep({ user, totalSteps, needsTotpCode, onDone }) {
  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [isBusy, setIsBusy] = useState(false);
  const problems = newPassword ? passwordProblems(newPassword, user.username) : [];

  const submit = async event => {
    event.preventDefault();
    setErrorMessage('');
    if (passwordProblems(newPassword, user.username).length)
      return setErrorMessage('Mật khẩu mới chưa đạt yêu cầu.');
    if (newPassword !== confirmPassword) return setErrorMessage('Hai lần nhập mật khẩu mới không khớp.');
    if (needsTotpCode && !/^\d{6}$/.test(totpCode)) return setErrorMessage('Mã 2FA gồm đúng 6 chữ số.');
    setIsBusy(true);
    try {
      // Chỉ gửi code khi tài khoản đã có 2FA: schema của server không nhận chuỗi rỗng
      await api.post(
        '/auth/password',
        needsTotpCode ? { oldPassword, newPassword, code: totpCode } : { oldPassword, newPassword },
      );
      await onDone();
    } catch (error) {
      setErrorMessage(apiErrorMessage(error));
    } finally {
      setIsBusy(false);
    }
  };

  const visibleRules = Object.entries(PASSWORD_RULES).filter(
    ([ruleCode]) => ruleCode !== 'TOO_LONG' || problems.includes('TOO_LONG'),
  );
  const passedRuleCount = newPassword
    ? visibleRules.filter(([ruleCode]) => !problems.includes(ruleCode)).length
    : 0;

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-lg">
      <StepHeader stepNumber={1} totalSteps={totalSteps} title="Đổi mật khẩu tạm">
        Mật khẩu Quản trị viên cấp chỉ dùng một lần. Hãy đặt mật khẩu của riêng bạn.
      </StepHeader>
      <Field id="setup-old-password" label="Mật khẩu tạm">
        <input
          id="setup-old-password"
          className="input-field px-md"
          type="password"
          value={oldPassword}
          onChange={event => setOldPassword(event.target.value)}
          autoComplete="current-password"
          autoFocus
        />
      </Field>
      <Field id="setup-new-password" label="Mật khẩu mới">
        <input
          id="setup-new-password"
          className="input-field px-md"
          type="password"
          value={newPassword}
          onChange={event => setNewPassword(event.target.value)}
          autoComplete="new-password"
          aria-describedby="setup-password-rules"
        />
      </Field>
      <StrengthBar passedCount={passedRuleCount} totalCount={visibleRules.length} />
      {/* Hiện từng quy tắc còn thiếu, đúng mã lỗi server dùng (shared/passwordPolicy.js). */}
      <ul
        id="setup-password-rules"
        className="grid grid-cols-1 gap-x-md gap-y-xs rounded-sm border border-outline bg-surface-canvas p-md sm:grid-cols-2"
      >
        {visibleRules.map(([ruleCode, ruleText]) => {
          const isPassed = newPassword && !problems.includes(ruleCode);
          return (
            <li key={ruleCode} className="flex items-center gap-xs">
              <Icon
                name={isPassed ? 'check_circle' : 'radio_button_unchecked'}
                className={`text-body-md ${isPassed ? 'text-emerald-dark' : 'text-on-surface-muted'}`}
              />
              <span
                className={`font-label text-label-md ${isPassed ? 'text-on-surface' : 'text-on-surface-secondary'}`}
              >
                {ruleText}
              </span>
            </li>
          );
        })}
      </ul>
      <Field id="setup-confirm-password" label="Nhập lại mật khẩu mới">
        <input
          id="setup-confirm-password"
          className="input-field px-md"
          type="password"
          value={confirmPassword}
          onChange={event => setConfirmPassword(event.target.value)}
          autoComplete="new-password"
        />
      </Field>
      {needsTotpCode && (
        <Field
          id="setup-totp-code"
          label="Mã 2FA"
          hint="Tài khoản đã bật xác thực 2 bước: nhập mã 6 số đang hiện trong ứng dụng xác thực."
        >
          <input
            id="setup-totp-code"
            className="input-field px-md font-mono tracking-[0.3em]"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={totpCode}
            onChange={event => setTotpCode(event.target.value.replace(/\D/g, ''))}
          />
        </Field>
      )}
      <ErrorNote message={errorMessage} />
      <button className="btn-primary w-full" disabled={isBusy}>
        {isBusy ? 'Đang lưu…' : 'Đổi mật khẩu'}
      </button>
    </form>
  );
}

/** Bước 2: quét QR rồi nhập một mã đúng để chứng minh đã quét thành công. */
function EnableTotpStep({ totalSteps, onDone }) {
  const [provisioning, setProvisioning] = useState(null);
  const [totpCode, setTotpCode] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [isBusy, setIsBusy] = useState(false);

  const createQrCode = async () => {
    setErrorMessage('');
    setIsBusy(true);
    try {
      const { data } = await api.post('/auth/2fa/setup');
      setProvisioning(data);
    } catch (error) {
      setErrorMessage(apiErrorMessage(error));
    } finally {
      setIsBusy(false);
    }
  };

  const submit = async event => {
    event.preventDefault();
    setErrorMessage('');
    if (!/^\d{6}$/.test(totpCode)) return setErrorMessage('Mã gồm đúng 6 chữ số.');
    setIsBusy(true);
    try {
      await api.post('/auth/2fa/enable', { code: totpCode });
      await onDone();
    } catch (error) {
      setTotpCode('');
      setErrorMessage(apiErrorMessage(error));
    } finally {
      setIsBusy(false);
    }
  };

  // Lấy secret từ otpauth://...?secret=XXX để người không quét được QR có thể gõ tay.
  const manualSecret = provisioning ? new URL(provisioning.otpauthUrl).searchParams.get('secret') : '';

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-lg">
      <StepHeader stepNumber={2} totalSteps={totalSteps} title="Bật xác thực 2 lớp">
        Mỗi lần đăng nhập cần thêm mã 6 số trong ứng dụng Google Authenticator trên điện thoại của bạn.
      </StepHeader>
      {!provisioning ? (
        <button type="button" className="btn-primary w-full" onClick={createQrCode} disabled={isBusy}>
          <Icon name="qr_code_2" className="text-headline-md" />
          {isBusy ? 'Đang tạo…' : 'Tạo mã QR'}
        </button>
      ) : (
        <>
          <div className="flex flex-col items-center gap-md rounded-md border border-outline bg-surface-canvas p-lg sm:flex-row sm:items-start">
            <img
              className="h-40 w-40 shrink-0 rounded-sm border border-outline bg-surface p-xs"
              src={provisioning.qrDataUrl}
              alt="Mã QR để thêm tài khoản vào Google Authenticator"
            />
            <div className="flex flex-col gap-sm">
              <p className="font-body text-body-sm text-on-surface-secondary">
                Mở Google Authenticator, chọn thêm tài khoản và quét mã QR.
              </p>
              <p className="font-body text-body-sm text-on-surface-secondary">
                Không quét được thì nhập tay khóa:{' '}
                <span className="break-all font-mono text-mono-sm text-on-surface">{manualSecret}</span>
              </p>
            </div>
          </div>
          <Field id="setup-totp" label="Mã 6 số trong ứng dụng">
            <input
              id="setup-totp"
              className="h-14 w-full rounded border border-outline-strong bg-surface-canvas text-center font-mono text-headline-lg tracking-[0.5em] text-on-surface tabular-nums focus:border-emerald-dark focus:ring-2 focus:ring-emerald-dark"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={totpCode}
              onChange={event => setTotpCode(event.target.value.replace(/\D/g, ''))}
              autoFocus
            />
          </Field>
          <button className="btn-primary w-full" disabled={isBusy}>
            {isBusy ? 'Đang kiểm tra…' : 'Bật 2FA'}
          </button>
        </>
      )}
      <ErrorNote message={errorMessage} />
    </form>
  );
}

/**
 * Bước 3: sinh cặp khóa mã hóa ECDH và cặp khóa ký ECDSA (A GĐ6) ngay trong trình duyệt, bọc chung bằng
 * mật khẩu khóa (M06). A GĐ9: bản bọc cất trên thiết bị này (deviceKeys.js), chỉ hai khóa CÔNG KHAI
 * lên server. Khóa bí mật không bao giờ rời thiết bị, kể cả ở dạng đã bọc.
 */
function CreateKeysStep({ user, totalSteps, onDone }) {
  const [passphrase, setPassphrase] = useState('');
  const [confirmPassphrase, setConfirmPassphrase] = useState('');
  const [understood, setUnderstood] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [isBusy, setIsBusy] = useState(false);

  const submit = async event => {
    event.preventDefault();
    setErrorMessage('');
    if ([...passphrase].length < MIN_PASSPHRASE_LENGTH)
      return setErrorMessage(`Mật khẩu khóa cần ít nhất ${MIN_PASSPHRASE_LENGTH} ký tự.`);
    if (passphrase !== confirmPassphrase) return setErrorMessage('Hai lần nhập mật khẩu khóa không khớp.');
    if (!understood)
      return setErrorMessage('Hãy xác nhận bạn đã hiểu: quên mật khẩu khóa thì không khôi phục được.');
    setIsBusy(true);
    try {
      // PBKDF2 310000 vòng mất vài trăm mili giây: nút hiện "Đang tạo khóa…" để người dùng không bấm lại.
      const userKeys = await generateUserKeys(passphrase);
      const { publicKeyJwk, signingPublicKeyJwk, encPrivateKey } = userKeys;
      // CẤT TRƯỚC, GỬI SAU: máy không giữ được bản bọc (trình duyệt chặn lưu) thì dừng ở đây. Gửi khóa
      // công khai lên trước mà máy không giữ được bản bọc thì tài khoản có khóa nhưng không ai mở được.
      saveDeviceKeys(user.id, userKeys);
      try {
        // Chỉ gửi hai khóa CÔNG KHAI (mã hóa, ký). Bản bọc khóa bí mật ở lại máy này.
        await api.put('/me/keys', { publicKey: publicKeyJwk, signingPublicKey: signingPublicKeyJwk });
      } catch (error) {
        // Server không nhận (lỗi mạng, đã có khóa): bỏ bản vừa cất, để lần sau tạo lại cho sạch.
        forgetDeviceKeys(user.id);
        throw error;
      }
      // Vừa đặt mật khẩu khóa xong thì mở khóa luôn, khỏi bắt nhập lại ở SC04.
      const { privateKey, signingKey } = await unlockUserKeys(encPrivateKey, passphrase);
      keyStore.setPrivateKey(privateKey);
      keyStore.setSigningKey(signingKey);
      await onDone();
    } catch (error) {
      setErrorMessage(apiErrorMessage(error, 'Không tạo được khóa mã hóa, vui lòng thử lại.'));
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-lg">
      <StepHeader stepNumber={3} totalSteps={totalSteps} title="Tạo khóa mã hóa">
        Trình duyệt sinh hai cặp khóa P-256: một để mã hóa (ECDH), một để ký mỗi hành động của bạn (ECDSA).
        Hai khóa bí mật được khóa bằng mật khẩu khóa và chỉ cất trên trình duyệt này, server chỉ nhận hai khóa
        công khai. Vì vậy server không đọc được nội dung nhiệm vụ, không ký thay bạn được, và máy khác dù biết
        mật khẩu cũng không mở được. Không cần cài thêm tiện ích nào.
      </StepHeader>
      <Field
        id="setup-passphrase"
        label="Mật khẩu khóa"
        hint={`Ít nhất ${MIN_PASSPHRASE_LENGTH} ký tự, nên khác mật khẩu đăng nhập. Mỗi lần đăng nhập bạn sẽ nhập mật khẩu này để mở khóa.`}
      >
        <input
          id="setup-passphrase"
          className="input-field px-md"
          type="password"
          value={passphrase}
          onChange={event => setPassphrase(event.target.value)}
          autoComplete="new-password"
          autoFocus
        />
      </Field>
      <Field id="setup-confirm-passphrase" label="Nhập lại mật khẩu khóa">
        <input
          id="setup-confirm-passphrase"
          className="input-field px-md"
          type="password"
          value={confirmPassphrase}
          onChange={event => setConfirmPassphrase(event.target.value)}
          autoComplete="new-password"
        />
      </Field>
      <div className="flex gap-sm rounded-sm border border-amber-border bg-amber-surface p-md">
        <Icon name="warning" className="shrink-0 text-headline-md text-amber-dark" />
        <p className="font-body text-body-sm text-amber-dark">
          Khóa chỉ nằm trên trình duyệt này của thiết bị này. Đăng nhập ở máy khác, trình duyệt khác hay sau
          khi xóa dữ liệu trình duyệt sẽ không đọc được nhiệm vụ. Quên mật khẩu khóa hay mất thiết bị là mất
          quyền đọc mọi nhiệm vụ cũ, Quản trị viên cũng không khôi phục được.
        </p>
      </div>
      <label className="flex items-start gap-sm font-body text-body-sm text-on-surface">
        <input
          type="checkbox"
          className="mt-0.5 rounded border-outline-strong text-primary focus:ring-primary"
          checked={understood}
          onChange={event => setUnderstood(event.target.checked)}
        />
        Tôi đã hiểu: khóa chỉ dùng được trên thiết bị này, và tôi đã ghi nhớ mật khẩu khóa
      </label>
      <ErrorNote message={errorMessage} />
      <button className="btn-primary w-full" disabled={isBusy}>
        <Icon name="key" className="text-headline-md" />
        {isBusy ? 'Đang tạo khóa…' : 'Tạo khóa và hoàn tất'}
      </button>
    </form>
  );
}

export function SetupPage() {
  const session = useSession();
  const navigate = useNavigate();
  if (session.status === 'loading') return null;
  if (session.status !== 'authenticated') return <Navigate to="/dang-nhap" replace />;

  const { user, setup } = session;
  const totalSteps = needsEncryptionKeys(user) ? 3 : 2;

  /** Xong một bước: hỏi lại server; xong hết thì vào ứng dụng. */
  const handleStepDone = async () => {
    const sessionData = await session.reloadSession();
    session.markKeyUnlocked();
    if (sessionData && isSetupComplete(sessionData.user, sessionData.setup)) {
      navigate(homePathFor(sessionData.user), { replace: true });
    }
  };

  let currentStep;
  if (setup.mustChangePassword)
    currentStep = (
      <ChangeTemporaryPasswordStep
        user={user}
        totalSteps={totalSteps}
        needsTotpCode={setup.totpEnabled}
        onDone={handleStepDone}
      />
    );
  else if (!setup.totpEnabled)
    currentStep = <EnableTotpStep totalSteps={totalSteps} onDone={handleStepDone} />;
  else if (needsEncryptionKeys(user) && !user.hasKeys)
    currentStep = <CreateKeysStep user={user} totalSteps={totalSteps} onDone={handleStepDone} />;
  else return <Navigate to={homePathFor(user)} replace />;

  return (
    <AuthShell
      wide
      cardTitle="Thiết lập bảo mật 3 lớp"
      cardIcon="key"
      cardDetail="ECDH P-256 · ECDSA P-256 · TOTP"
    >
      {currentStep}
      <button
        type="button"
        className="inline-flex items-center gap-xs self-start font-label text-label-md text-on-surface-secondary hover:text-on-surface"
        onClick={session.logout}
      >
        <Icon name="logout" className="text-body-md" />
        Đăng xuất
      </button>
    </AuthShell>
  );
}
