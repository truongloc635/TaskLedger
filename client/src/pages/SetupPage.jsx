// SC03 Thiết lập lần đầu (M07-R03, R04, US-02): 3 bước, làm lần lượt, mỗi bước xong mới mở bước sau.
//   Bước 1  đổi mật khẩu tạm (Quản trị viên cấp) thành mật khẩu của mình
//   Bước 2  quét QR bằng Google Authenticator, nhập một mã đúng để bật 2FA
//   Bước 3  (Lãnh đạo, Nhân viên) đặt mật khẩu khóa, sinh cặp khóa ECDH ngay trong trình duyệt (M06).
//           A GĐ9: bản bọc khóa bí mật cất trên CHÍNH thiết bị này, server chỉ nhận khóa công khai.
// Bước hiện tại suy ra từ dữ liệu server (setup, hasKeys), không lưu ở trình duyệt: tải lại trang giữa
// chừng thì vẫn mở đúng bước còn thiếu.
import { useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { passwordProblems, PASSWORD_RULES } from '@taskledger/shared';
import { api, apiErrorMessage } from '../api/client.js';
import { generateUserKeys, unlockUserKeys, keyStore } from '../crypto/index.js';
import { saveDeviceKeys, forgetDeviceKeys } from '../deviceKeys.js';
import { useSession, needsEncryptionKeys, isSetupComplete, homePathFor } from '../session.jsx';
import { AuthShell } from './AuthShell.jsx';

/** Mật khẩu khóa tối thiểu 12 ký tự: nó bảo vệ khóa bí mật khỏi bị đoán offline nếu server bị lộ. */
export const MIN_PASSPHRASE_LENGTH = 12;

function StepHeader({ stepNumber, totalSteps, title }) {
  return (
    <>
      <p className="small muted" style={{ marginBottom: 4 }}>
        Bước {stepNumber}/{totalSteps}
      </p>
      <h1 style={{ fontSize: 30 }}>{title}</h1>
    </>
  );
}

function ErrorNote({ message }) {
  if (!message) return null;
  return (
    <div className="note bad" role="alert" style={{ marginTop: 12 }}>
      {message}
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

  return (
    <form onSubmit={submit} noValidate>
      <StepHeader stepNumber={1} totalSteps={totalSteps} title="Đổi mật khẩu tạm" />
      <p className="muted" style={{ marginTop: 8 }}>
        Mật khẩu Quản trị viên cấp chỉ dùng một lần. Hãy đặt mật khẩu của riêng bạn.
      </p>
      <label className="f" htmlFor="setup-old-password">
        Mật khẩu tạm
      </label>
      <input
        id="setup-old-password"
        type="password"
        value={oldPassword}
        onChange={event => setOldPassword(event.target.value)}
        autoComplete="current-password"
        autoFocus
      />
      <label className="f" htmlFor="setup-new-password">
        Mật khẩu mới
      </label>
      <input
        id="setup-new-password"
        type="password"
        value={newPassword}
        onChange={event => setNewPassword(event.target.value)}
        autoComplete="new-password"
        aria-describedby="setup-password-rules"
      />
      {/* Hiện từng quy tắc còn thiếu, đúng mã lỗi server dùng (shared/passwordPolicy.js). */}
      <ul id="setup-password-rules" className="small" style={{ margin: '6px 0 0', paddingLeft: 18 }}>
        {Object.entries(PASSWORD_RULES)
          .filter(([ruleCode]) => ruleCode !== 'TOO_LONG' || problems.includes('TOO_LONG'))
          .map(([ruleCode, ruleText]) => (
            <li key={ruleCode} className={newPassword && !problems.includes(ruleCode) ? 'ok-t' : 'muted'}>
              {ruleText}
            </li>
          ))}
      </ul>
      <label className="f" htmlFor="setup-confirm-password">
        Nhập lại mật khẩu mới
      </label>
      <input
        id="setup-confirm-password"
        type="password"
        value={confirmPassword}
        onChange={event => setConfirmPassword(event.target.value)}
        autoComplete="new-password"
      />
      {needsTotpCode && (
        <>
          <label className="f" htmlFor="setup-totp-code">
            Mã 2FA
          </label>
          <input
            id="setup-totp-code"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={totpCode}
            onChange={event => setTotpCode(event.target.value.replace(/\D/g, ''))}
          />
          <div className="small muted" style={{ marginTop: 4 }}>
            Tài khoản đã bật xác thực 2 bước: nhập mã 6 số đang hiện trong ứng dụng xác thực.
          </div>
        </>
      )}
      <ErrorNote message={errorMessage} />
      <button className="btn" style={{ width: '100%', marginTop: 16 }} disabled={isBusy}>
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
    <form onSubmit={submit} noValidate>
      <StepHeader stepNumber={2} totalSteps={totalSteps} title="Bật xác thực 2 lớp" />
      <p className="muted" style={{ marginTop: 8 }}>
        Mỗi lần đăng nhập cần thêm mã 6 số trong ứng dụng Google Authenticator trên điện thoại của bạn.
      </p>
      {!provisioning ? (
        <button
          type="button"
          className="btn"
          style={{ marginTop: 12 }}
          onClick={createQrCode}
          disabled={isBusy}
        >
          {isBusy ? 'Đang tạo…' : 'Tạo mã QR'}
        </button>
      ) : (
        <>
          <img
            className="qr"
            src={provisioning.qrDataUrl}
            alt="Mã QR để thêm tài khoản vào Google Authenticator"
          />
          <p className="small muted">
            Không quét được thì nhập tay khóa: <span className="mono">{manualSecret}</span>
          </p>
          <label className="f" htmlFor="setup-totp">
            Mã 6 số trong ứng dụng
          </label>
          <input
            id="setup-totp"
            className="otp"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={totpCode}
            onChange={event => setTotpCode(event.target.value.replace(/\D/g, ''))}
            autoFocus
          />
          <button className="btn" style={{ width: '100%', marginTop: 16 }} disabled={isBusy}>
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
    <form onSubmit={submit} noValidate>
      <StepHeader stepNumber={3} totalSteps={totalSteps} title="Tạo khóa mã hóa" />
      <p className="muted" style={{ marginTop: 8 }}>
        Trình duyệt sinh hai cặp khóa P-256: một để mã hóa (ECDH), một để ký mỗi hành động của bạn (ECDSA).
        Hai khóa bí mật được khóa bằng mật khẩu khóa và chỉ cất trên trình duyệt này, server chỉ nhận hai khóa
        công khai. Vì vậy server không đọc được nội dung nhiệm vụ, không ký thay bạn được, và máy khác dù biết
        mật khẩu cũng không mở được. Không cần cài thêm tiện ích nào.
      </p>
      <label className="f" htmlFor="setup-passphrase">
        Mật khẩu khóa
      </label>
      <input
        id="setup-passphrase"
        type="password"
        value={passphrase}
        onChange={event => setPassphrase(event.target.value)}
        autoComplete="new-password"
        autoFocus
      />
      <div className="small muted" style={{ marginTop: 4 }}>
        Ít nhất {MIN_PASSPHRASE_LENGTH} ký tự, nên khác mật khẩu đăng nhập. Mỗi lần đăng nhập bạn sẽ nhập mật
        khẩu này để mở khóa.
      </div>
      <label className="f" htmlFor="setup-confirm-passphrase">
        Nhập lại mật khẩu khóa
      </label>
      <input
        id="setup-confirm-passphrase"
        type="password"
        value={confirmPassphrase}
        onChange={event => setConfirmPassphrase(event.target.value)}
        autoComplete="new-password"
      />
      <div className="note warn" style={{ marginTop: 14 }}>
        Khóa chỉ nằm trên trình duyệt này của thiết bị này. Đăng nhập ở máy khác, trình duyệt khác hay sau khi
        xóa dữ liệu trình duyệt sẽ không đọc được nhiệm vụ. Quên mật khẩu khóa hay mất thiết bị là mất quyền
        đọc mọi nhiệm vụ cũ, Quản trị viên cũng không khôi phục được.
      </div>
      <label className="row small" style={{ marginTop: 10 }}>
        <input type="checkbox" checked={understood} onChange={event => setUnderstood(event.target.checked)} />
        Tôi đã hiểu: khóa chỉ dùng được trên thiết bị này, và tôi đã ghi nhớ mật khẩu khóa
      </label>
      <ErrorNote message={errorMessage} />
      <button className="btn" style={{ width: '100%', marginTop: 16 }} disabled={isBusy}>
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
    <AuthShell>
      {currentStep}
      <button
        type="button"
        className="btn ghost sm"
        style={{ marginTop: 22, alignSelf: 'flex-start' }}
        onClick={session.logout}
      >
        Đăng xuất
      </button>
    </AuthShell>
  );
}
