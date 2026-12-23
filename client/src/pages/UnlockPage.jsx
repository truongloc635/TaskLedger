// SC04 Mở khóa mã hóa (M07-R04, giao diện 2.0 theo bản mẫu sc_04): sau mỗi lần đăng nhập, nhập mật khẩu khóa để mở khóa bí mật ECDH và
// khóa ký ECDSA (A GĐ6).
//
// Khóa đã mở chỉ nằm trong bộ nhớ của tab (keyStore, M06-R10). Tải lại trang hay mở tab mới là phải
// nhập lại: đó là cố ý, không lưu khóa đã mở xuống bộ nhớ lưu bền nào của trình duyệt.
//
// A GĐ9: bản bọc khóa bí mật lấy từ THIẾT BỊ NÀY (deviceKeys.js), không còn tải từ server. Server chỉ
// đưa khóa công khai để đối chiếu. Ba trường hợp:
//   ready     máy có bản bọc đúng khóa đang dùng: hiện ô nhập mật khẩu khóa như cũ
//   missing   máy mới / đã xóa dữ liệu trình duyệt: báo không mở được ở đây, KHÔNG hiện ô mật khẩu
//             (có nhập đúng mật khẩu cũng không có gì để mở)
//   outdated  bản bọc của khóa cũ (Quản trị viên đã cấp lại khóa): bỏ bản cũ, báo như missing
import { useEffect, useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { api, apiErrorMessage } from '../api/client.js';
import { unlockUserKeys, keyStore, WrongPassphraseError } from '../crypto/index.js';
import { loadDeviceKeys, forgetDeviceKeys, deviceKeyStatus } from '../deviceKeys.js';
import { useSession, requiredGatePath, homePathFor } from '../session.jsx';
import { AuthShell, AuthError } from './AuthShell.jsx';
import { Icon } from '../components/Icon.jsx';

/** Đọc khóa công khai trên server rồi so với bản bọc trên thiết bị. */
async function checkThisDevice(userId) {
  const { data: serverKeys } = await api.get('/me/keys');
  const deviceKeys = loadDeviceKeys(userId);
  const status = deviceKeyStatus(deviceKeys, serverKeys);
  // Bản bọc của khóa cũ không bao giờ dùng lại được (server không nhận lại khóa cũ): bỏ luôn cho gọn.
  if (status === 'outdated') forgetDeviceKeys(userId);
  return { status, deviceKeys: status === 'ready' ? deviceKeys : null };
}

export function UnlockPage() {
  const session = useSession();
  const navigate = useNavigate();
  const [passphrase, setPassphrase] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [isBusy, setIsBusy] = useState(false);
  // null: đang kiểm thiết bị; sau đó { status, deviceKeys }
  const [deviceCheck, setDeviceCheck] = useState(null);

  const userId = session.user?.id;
  const isOnThisPage = session.status !== 'loading' && requiredGatePath(session) === '/mo-khoa';

  useEffect(() => {
    if (!isOnThisPage || !userId) return;
    let isCancelled = false;
    checkThisDevice(userId)
      .then(result => !isCancelled && setDeviceCheck(result))
      .catch(error => !isCancelled && setErrorMessage(apiErrorMessage(error)));
    return () => {
      isCancelled = true;
    };
  }, [isOnThisPage, userId]);

  if (session.status === 'loading') return null;
  const gatePath = requiredGatePath(session);
  if (gatePath !== '/mo-khoa') return <Navigate to={gatePath ?? homePathFor(session.user)} replace />;

  const submit = async event => {
    event.preventDefault();
    setErrorMessage('');
    if (!passphrase) return setErrorMessage('Nhập mật khẩu khóa để giải mã dữ liệu.');
    setIsBusy(true);
    try {
      const { privateKey, signingKey } = await unlockUserKeys(
        deviceCheck.deviceKeys.encPrivateKey,
        passphrase,
      );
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

  const logoutButton = (
    <button
      type="button"
      className="self-center font-label text-label-md text-on-surface-secondary hover:text-on-surface"
      onClick={session.logout}
    >
      Đăng xuất
    </button>
  );
  // Ba trạng thái dùng chung một khung, chỉ khác dòng chữ trong thẻ bên trái.
  const shellProps = {
    cardTitle: 'Kho khóa thiết bị cục bộ',
    cardIcon: 'key',
    cardDetail: 'session_memory: locked · zero_server_copy',
  };

  if (!deviceCheck) {
    return (
      <AuthShell {...shellProps}>
        <h1 className="text-center font-headline text-headline-lg text-on-surface">Mở khóa mã hóa</h1>
        {errorMessage ? (
          <AuthError message={errorMessage} />
        ) : (
          <p className="text-center font-body text-body-md text-on-surface-secondary">
            Đang kiểm tra khóa trên thiết bị này…
          </p>
        )}
        {logoutButton}
      </AuthShell>
    );
  }

  if (deviceCheck.status !== 'ready') {
    return (
      <AuthShell {...shellProps}>
        <header className="flex flex-col items-center gap-md text-center">
          <span className="inline-flex h-14 w-14 items-center justify-center rounded-full border border-crimson-border bg-crimson-surface text-crimson">
            <Icon name="phonelink_erase" className="text-headline-lg" />
          </span>
          <h1 className="text-balance font-headline text-headline-lg text-on-surface">
            Thiết bị này không có khóa
          </h1>
        </header>
        <div
          role="alert"
          className="flex flex-col gap-sm rounded-md border border-crimson-border bg-crimson-surface p-lg"
        >
          <div className="flex items-center gap-sm text-crimson-dark">
            <Icon name="gpp_maybe" className="shrink-0 text-headline-md" />
            <span className="font-title text-title-sm">Không tìm thấy khóa giải mã E2EE</span>
          </div>
          <p className="text-pretty font-body text-body-sm text-crimson-dark">
            {deviceCheck.status === 'outdated'
              ? 'Khóa cất trên trình duyệt này là khóa cũ, tài khoản đã được cấp khóa mới ở nơi khác.'
              : 'Trình duyệt này không giữ khóa của tài khoản.'}{' '}
            Khóa chỉ nằm trên thiết bị và trình duyệt đã tạo khóa, nên ở đây không đọc được nhiệm vụ hay chat.
          </p>
        </div>
        <p className="font-body text-body-sm text-on-surface-secondary">
          Hãy dùng đúng thiết bị đó. Nếu đã mất thiết bị hoặc đã xóa dữ liệu trình duyệt, liên hệ Quản trị
          viên để được cấp lại khóa; nhiệm vụ cũ sẽ không đọc được nữa.
        </p>
        <button type="button" className="btn-secondary w-full" onClick={session.logout}>
          Đăng xuất
        </button>
      </AuthShell>
    );
  }

  return (
    <AuthShell {...shellProps}>
      <header className="flex flex-col items-center gap-md text-center">
        <span className="inline-flex h-14 w-14 items-center justify-center rounded-full border border-emerald-border bg-emerald-surface text-emerald-dark">
          <Icon name="key" filled className="text-headline-lg" />
        </span>
        <span className="inline-flex items-center gap-xs rounded-full border border-emerald-border bg-emerald-surface px-md py-xs text-emerald-dark">
          <span className="h-1.5 w-1.5 rounded-full bg-emerald" aria-hidden="true" />
          <span className="font-label text-label-md">Đã nhận diện khóa trên thiết bị này</span>
        </span>
        <div className="flex flex-col gap-xs">
          <h1 className="font-headline text-headline-lg text-on-surface">Mở khóa mã hóa</h1>
          <p className="text-pretty font-body text-body-md text-on-surface-secondary">
            Nhập mật khẩu khóa để mở khóa mã hóa và khóa ký cất trên thiết bị này. Khóa đã mở chỉ nằm trong bộ
            nhớ của tab này.
          </p>
        </div>
      </header>
      <form onSubmit={submit} noValidate className="flex flex-col gap-lg">
        <div className="flex flex-col gap-xs">
          <label className="field-label" htmlFor="unlock-passphrase">
            Mật khẩu khóa
          </label>
          <div className="relative flex items-center">
            <Icon
              name="lock"
              className="pointer-events-none absolute left-md text-headline-md text-on-surface-secondary"
            />
            <input
              id="unlock-passphrase"
              className="input-field pl-2xl pr-md"
              type="password"
              value={passphrase}
              onChange={event => setPassphrase(event.target.value)}
              autoComplete="current-password"
              autoFocus
            />
          </div>
        </div>
        <AuthError message={errorMessage} />
        <button className="btn-primary w-full" disabled={isBusy}>
          {isBusy ? 'Đang mở khóa…' : 'Mở khóa'}
        </button>
        {logoutButton}
      </form>
    </AuthShell>
  );
}
