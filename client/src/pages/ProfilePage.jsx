// SC05 Hồ sơ cá nhân (M07-R05): thông tin tài khoản, dấu vân tay khóa công khai, liên kết ví, đổi mật khẩu.
import { useEffect, useState } from 'react';
import { passwordProblems, PASSWORD_RULES } from '@taskledger/shared';
import { api, apiErrorMessage } from '../api/client.js';
import { fingerprint } from '../crypto/index.js';
import { formatEther } from 'ethers';
import {
  currentWalletAddress,
  linkBrowserWallet,
  translateChainError,
  walletBalance,
} from '../chain/wallet.js';
import { useSession, needsEncryptionKeys } from '../session.jsx';
import { useToast } from '../components/Toast.jsx';
import { Stamp } from '../components/Badges.jsx';
import { ROLE_LABEL } from '../labels.js';

/**
 * Ví của người dùng (M04-R03, M07 GĐ13). Ví sinh trong trình duyệt lúc tạo khóa và tự liên kết, nên
 * thường chỉ cần HIỆN địa chỉ và số dư. Nút "Liên kết ví" chỉ còn cho trường hợp lần trước bị lỗi mạng.
 * Liên kết = ký thông điệp chứa nonce do server cấp: chứng minh giữ khóa ví, không tốn phí, không ghi chain.
 */
function WalletSection({ user, onLinked }) {
  const showToast = useToast();
  const [isBusy, setIsBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [balanceText, setBalanceText] = useState('');
  const browserWallet = currentWalletAddress();

  useEffect(() => {
    if (!user.wallet) return;
    let isCancelled = false;
    walletBalance(user.wallet)
      .then(balance => !isCancelled && setBalanceText(`${Number(formatEther(balance)).toFixed(4)} ETH thử`))
      .catch(() => !isCancelled && setBalanceText('không đọc được (node blockchain chưa chạy?)'));
    return () => {
      isCancelled = true;
    };
  }, [user.wallet]);

  const linkWallet = async () => {
    setErrorMessage('');
    setIsBusy(true);
    try {
      await linkBrowserWallet();
      await onLinked();
      showToast('Đã liên kết ví. Server đã đăng ký ví lên contract và nạp phí gas.');
    } catch (error) {
      setErrorMessage(error.response ? apiErrorMessage(error) : translateChainError(error));
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <>
      <h3 style={{ marginTop: 18 }}>Ví blockchain</h3>
      {user.wallet ? (
        <>
          <p className="mono">{user.wallet}</p>
          <p className="small muted">Số dư: {balanceText || 'đang đọc…'}</p>
          <p className="small muted">
            Ví sinh trong trình duyệt và khóa bằng mật khẩu khóa của bạn; chỉ bạn ký được giao dịch bằng ví
            này. Đổi ví phải nhờ Quản trị viên: các nhiệm vụ đang mở đã ghi ví này trên blockchain.
          </p>
        </>
      ) : (
        <>
          <p className="muted small">
            Chưa liên kết. {browserWallet ? `Ví trong trình duyệt: ${browserWallet}.` : 'Chưa mở khóa ví.'}
          </p>
          <button type="button" className="btn" onClick={linkWallet} disabled={isBusy || !browserWallet}>
            {isBusy ? 'Đang liên kết…' : 'Liên kết ví'}
          </button>
        </>
      )}
      {errorMessage && (
        <div className="note bad" role="alert" style={{ marginTop: 10 }}>
          {errorMessage}
        </div>
      )}
    </>
  );
}

function ChangePasswordForm({ user }) {
  const showToast = useToast();
  const [formValues, setFormValues] = useState({ oldPassword: '', newPassword: '', code: '' });
  const [errorMessage, setErrorMessage] = useState('');
  const [isBusy, setIsBusy] = useState(false);

  const setField = (fieldName, value) => {
    setFormValues(current => ({ ...current, [fieldName]: value }));
    setErrorMessage('');
  };

  const submit = async event => {
    event.preventDefault();
    const problems = passwordProblems(formValues.newPassword, user.username);
    if (problems.length) {
      return setErrorMessage(
        'Mật khẩu mới chưa đạt: ' + problems.map(code => PASSWORD_RULES[code].toLowerCase()).join(', ') + '.',
      );
    }
    if (!/^\d{6}$/.test(formValues.code)) return setErrorMessage('Mã 2FA gồm đúng 6 chữ số.');
    setIsBusy(true);
    try {
      await api.post('/auth/password', formValues);
      setFormValues({ oldPassword: '', newPassword: '', code: '' });
      showToast('Đã đổi mật khẩu. Các phiên đăng nhập khác đã bị thu hồi.');
    } catch (error) {
      setErrorMessage(apiErrorMessage(error));
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <form className="card" onSubmit={submit} noValidate>
      <h2>Đổi mật khẩu</h2>
      <label className="f" htmlFor="profile-old-password">
        Mật khẩu cũ
      </label>
      <input
        id="profile-old-password"
        type="password"
        autoComplete="current-password"
        value={formValues.oldPassword}
        onChange={event => setField('oldPassword', event.target.value)}
      />
      <label className="f" htmlFor="profile-new-password">
        Mật khẩu mới
      </label>
      <input
        id="profile-new-password"
        type="password"
        autoComplete="new-password"
        value={formValues.newPassword}
        onChange={event => setField('newPassword', event.target.value)}
      />
      <div className="small muted" style={{ marginTop: 4 }}>
        Ít nhất 10 ký tự, có chữ hoa, chữ thường, số và ký tự đặc biệt.
      </div>
      <label className="f" htmlFor="profile-code">
        Mã 2FA
      </label>
      <input
        id="profile-code"
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={6}
        value={formValues.code}
        onChange={event => setField('code', event.target.value.replace(/\D/g, ''))}
      />
      {errorMessage && (
        <div className="note bad" role="alert" style={{ marginTop: 12 }}>
          {errorMessage}
        </div>
      )}
      <p className="small muted" style={{ marginTop: 10 }}>
        Đổi xong, mọi phiên đăng nhập khác bị thu hồi.
      </p>
      <button className="btn" disabled={isBusy}>
        {isBusy ? 'Đang lưu…' : 'Đổi mật khẩu'}
      </button>
    </form>
  );
}

export function ProfilePage() {
  const { user, reloadSession } = useSession();
  const [keyFingerprint, setKeyFingerprint] = useState('');

  useEffect(() => {
    if (!needsEncryptionKeys(user)) return;
    // Dấu vân tay tính trên trình duyệt từ khóa công khai, để so trực tiếp với đồng nghiệp (mục 9.6).
    api
      .get('/me/keys')
      .then(({ data }) => fingerprint(data.publicKey))
      .then(setKeyFingerprint)
      .catch(() => setKeyFingerprint('Không đọc được khóa công khai.'));
  }, [user]);

  return (
    <>
      <div className="head">
        <div>
          <h1>Hồ sơ</h1>
          <div className="muted">
            {user.displayName} · {user.username}
          </div>
        </div>
      </div>
      <div className="two">
        <div className="card">
          <h2>Tài khoản</h2>
          <dl className="kv" style={{ fontSize: 15, gap: '8px 16px' }}>
            <dt>Vai trò</dt>
            <dd>{ROLE_LABEL[user.role]}</dd>
            <dt>Cấp mật</dt>
            <dd>
              <Stamp level={user.clearance} />
            </dd>
            <dt>2FA</dt>
            <dd className="ok-t">Đã bật</dd>
          </dl>
          {needsEncryptionKeys(user) && (
            <>
              <h3 style={{ marginTop: 18 }}>Dấu vân tay khóa công khai</h3>
              <div className="note mono">{keyFingerprint || 'Đang tính…'}</div>
              <p className="small muted" style={{ marginTop: 6 }}>
                So dãy này trực tiếp với đồng nghiệp để chắc server không tráo khóa.
              </p>
              <WalletSection user={user} onLinked={reloadSession} />
            </>
          )}
        </div>
        <ChangePasswordForm user={user} />
      </div>
    </>
  );
}
