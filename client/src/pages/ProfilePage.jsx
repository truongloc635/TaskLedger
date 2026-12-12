// SC05 Hồ sơ cá nhân (M07-R05): thông tin tài khoản, dấu vân tay khóa công khai, đổi mật khẩu.
import { useEffect, useState } from 'react';
import { passwordProblems, PASSWORD_RULES } from '@taskledger/shared';
import { api, apiErrorMessage } from '../api/client.js';
import { fingerprint } from '../crypto/index.js';
import { useSession, needsEncryptionKeys } from '../session.jsx';
import { useToast } from '../components/Toast.jsx';
import { Stamp } from '../components/Badges.jsx';
import { ROLE_LABEL } from '../labels.js';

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
  const { user } = useSession();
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
            </>
          )}
        </div>
        <ChangePasswordForm user={user} />
      </div>
    </>
  );
}
