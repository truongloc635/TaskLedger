// SC04 Mở khóa mã hóa (M07-R04): sau mỗi lần đăng nhập, nhập mật khẩu khóa để mở khóa bí mật ECDH và
// khóa ký ECDSA (A GĐ6).
//
// Khóa đã mở chỉ nằm trong bộ nhớ của tab (keyStore, M06-R10). Tải lại trang hay mở tab mới là phải
// nhập lại: đó là cố ý, không lưu khóa xuống bộ nhớ lưu bền nào của trình duyệt.
import { useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { api, apiErrorMessage } from '../api/client.js';
import { unlockUserKeys, keyStore, WrongPassphraseError } from '../crypto/index.js';
import { useSession, requiredGatePath, homePathFor } from '../session.jsx';
import { AuthShell } from './AuthShell.jsx';

export function UnlockPage() {
  const session = useSession();
  const navigate = useNavigate();
  const [passphrase, setPassphrase] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [isBusy, setIsBusy] = useState(false);

  if (session.status === 'loading') return null;
  const gatePath = requiredGatePath(session);
  if (gatePath !== '/mo-khoa') return <Navigate to={gatePath ?? homePathFor(session.user)} replace />;

  const submit = async event => {
    event.preventDefault();
    setErrorMessage('');
    if (!passphrase) return setErrorMessage('Nhập mật khẩu khóa để giải mã dữ liệu.');
    setIsBusy(true);
    try {
      const { data } = await api.get('/me/keys');
      const { privateKey, signingKey } = await unlockUserKeys(data.encPrivateKey, passphrase);
      keyStore.setPrivateKey(privateKey);
      // Tài khoản tạo khóa trước GĐ6 không có khóa ký: vẫn cho vào đọc nhiệm vụ, chat; trang chi tiết sẽ
      // báo là chưa thao tác được (TaskDetailPage).
      if (signingKey) keyStore.setSigningKey(signingKey);
      setPassphrase('');
      session.markKeyUnlocked();
      navigate(homePathFor(session.user), { replace: true });
    } catch (error) {
      setErrorMessage(
        error instanceof WrongPassphraseError ? 'Mật khẩu khóa không đúng.' : apiErrorMessage(error),
      );
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <AuthShell>
      <form onSubmit={submit} noValidate>
        <h1 style={{ fontSize: 30 }}>Mở khóa mã hóa</h1>
        <p className="muted" style={{ marginTop: 8 }}>
          Nhập mật khẩu khóa để mở khóa mã hóa và khóa ký ngay trên trình duyệt. Khóa chỉ nằm trong bộ nhớ của
          tab này.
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
