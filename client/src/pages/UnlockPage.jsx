// SC04 Mở khóa mã hóa (M07-R04): sau mỗi lần đăng nhập, nhập mật khẩu khóa để mở khóa bí mật ECDH
// và khóa ví (M07 GĐ13, ví nằm chung bản mã, không dùng MetaMask).
//
// Khóa đã mở chỉ nằm trong bộ nhớ của tab (keyStore, M06-R10). Tải lại trang hay mở tab mới là phải
// nhập lại: đó là cố ý, không lưu khóa xuống bộ nhớ lưu bền nào của trình duyệt.
import { useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { api, apiErrorMessage } from '../api/client.js';
import { unlockUserKeys, keyStore, WrongPassphraseError } from '../crypto/index.js';
import { linkBrowserWallet, walletAddressFromKey } from '../chain/wallet.js';
import { useSession, requiredGatePath, homePathFor } from '../session.jsx';
import { AuthShell } from './AuthShell.jsx';

const OLD_KEYS_MESSAGE =
  'Khóa của bạn được tạo trước khi có ví trong trình duyệt nên chưa có ví. Bạn vẫn đọc được nhiệm vụ, ' +
  'nhưng chưa ký được giao dịch. Liên hệ Quản trị viên để đặt lại khóa (tạo khóa và ví mới).';

export function UnlockPage() {
  const session = useSession();
  const navigate = useNavigate();
  const [passphrase, setPassphrase] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [isBusy, setIsBusy] = useState(false);
  const [walletWarning, setWalletWarning] = useState('');

  if (session.status === 'loading') return null;
  // Màn cảnh báo ví đứng TRƯỚC chốt chặn: mở khóa xong thì chốt chặn sẽ chuyển trang ngay, người dùng
  // không kịp đọc cảnh báo.
  if (walletWarning) {
    return (
      <AuthShell>
        <h1 style={{ fontSize: 30 }}>Đã mở khóa</h1>
        <div className="note warn" role="alert" style={{ marginTop: 12 }}>
          {walletWarning}
        </div>
        <button
          type="button"
          className="btn"
          style={{ marginTop: 16 }}
          onClick={() => navigate(homePathFor(session.user), { replace: true })}
        >
          Tiếp tục
        </button>
      </AuthShell>
    );
  }

  const gatePath = requiredGatePath(session);
  if (gatePath !== '/mo-khoa') return <Navigate to={gatePath ?? homePathFor(session.user)} replace />;

  const submit = async event => {
    event.preventDefault();
    setErrorMessage('');
    if (!passphrase) return setErrorMessage('Nhập mật khẩu khóa để giải mã dữ liệu.');
    setIsBusy(true);
    try {
      const { data } = await api.get('/me/keys');
      const { privateKey, walletPrivateKey } = await unlockUserKeys(data.encPrivateKey, passphrase);
      keyStore.setPrivateKey(privateKey);
      setPassphrase('');

      const problem = walletPrivateKey ? await prepareWallet(walletPrivateKey) : OLD_KEYS_MESSAGE;
      session.markKeyUnlocked();
      // Có vấn đề về ví thì vẫn cho vào (đọc nhiệm vụ, chat vẫn được), nhưng dừng lại cho người dùng đọc.
      if (problem) setWalletWarning(problem);
      else navigate(homePathFor(session.user), { replace: true });
    } catch (error) {
      setErrorMessage(
        error instanceof WrongPassphraseError ? 'Mật khẩu khóa không đúng.' : apiErrorMessage(error),
      );
    } finally {
      setIsBusy(false);
    }
  };

  /**
   * Đưa khóa ví vào kho; ví chưa liên kết (lần thiết lập trước bị lỗi mạng) thì liên kết luôn.
   * @returns {Promise<string>} câu báo vấn đề, hoặc '' nếu ví đã sẵn sàng ký
   */
  async function prepareWallet(walletPrivateKey) {
    keyStore.setWalletPrivateKey(walletPrivateKey);
    const browserWallet = walletAddressFromKey(walletPrivateKey);
    walletPrivateKey.fill(0);
    const linkedWallet = session.user.wallet?.toLowerCase() ?? null;
    if (linkedWallet === browserWallet) return '';
    if (linkedWallet) {
      return (
        `Tài khoản đang liên kết ví ${linkedWallet}, khác ví trong khóa của bạn (${browserWallet}). ` +
        'Bạn vẫn đọc được nhiệm vụ nhưng chưa ký được giao dịch. Nhờ Quản trị viên gỡ ví cũ.'
      );
    }
    try {
      await linkBrowserWallet();
      await session.reloadSession();
      return '';
    } catch (error) {
      return `Chưa liên kết được ví (${apiErrorMessage(error)}). Vào Hồ sơ để thử lại.`;
    }
  }

  return (
    <AuthShell>
      <form onSubmit={submit} noValidate>
        <h1 style={{ fontSize: 30 }}>Mở khóa mã hóa</h1>
        <p className="muted" style={{ marginTop: 8 }}>
          Nhập mật khẩu khóa để giải mã khóa bí mật ECDH và ví ký giao dịch ngay trên trình duyệt. Khóa chỉ
          nằm trong bộ nhớ của tab này.
        </p>
        <label className="f" htmlFor="unlock-passphrase">
          Mật khẩu khóa
        </label>
        <input
          id="unlock-passphrase"
          type="password"
          value={passphrase}
          onChange={event => setPassphrase(event.target.value)}
          autoComplete="current-password"
          autoFocus
        />
        {errorMessage && (
          <div className="note bad" role="alert" style={{ marginTop: 12 }}>
            {errorMessage}
          </div>
        )}
        <button className="btn" style={{ width: '100%', marginTop: 16 }} disabled={isBusy}>
          {isBusy ? 'Đang mở khóa…' : 'Mở khóa'}
        </button>
        <button type="button" className="btn ghost sm" style={{ marginTop: 22 }} onClick={session.logout}>
          Đăng xuất
        </button>
      </form>
    </AuthShell>
  );
}
