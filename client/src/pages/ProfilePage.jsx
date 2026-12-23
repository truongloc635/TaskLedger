// SC05 Hồ sơ cá nhân (M07-R05): thông tin tài khoản, dấu vân tay khóa công khai, đổi mật khẩu.
// Giao diện 2.0 theo bản mẫu sc_05: thẻ đầu trang có ô tên viết tắt, hai thẻ bên dưới.
import { useEffect, useState } from 'react';
import { passwordProblems, PASSWORD_RULES } from '@taskledger/shared';
import { api, apiErrorMessage } from '../api/client.js';
import { fingerprint } from '../crypto/index.js';
import { useSession, needsEncryptionKeys } from '../session.jsx';
import { useToast } from '../components/Toast.jsx';
import { Stamp, initialsOf } from '../components/Badges.jsx';
import { Icon } from '../components/Icon.jsx';
import { Notice } from '../components/Notice.jsx';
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
    <section className="panel-card flex flex-col gap-lg p-xl">
      <h2 className="section-title">Đổi mật khẩu đăng nhập</h2>
      <form className="flex flex-col gap-md" onSubmit={submit} noValidate>
        <div className="flex flex-col gap-xs">
          <label className="field-label" htmlFor="profile-old-password">
            Mật khẩu cũ
          </label>
          <input
            id="profile-old-password"
            className="input-field px-md"
            type="password"
            autoComplete="current-password"
            value={formValues.oldPassword}
            onChange={event => setField('oldPassword', event.target.value)}
          />
        </div>
        <div className="flex flex-col gap-xs">
          <label className="field-label" htmlFor="profile-new-password">
            Mật khẩu mới
          </label>
          <input
            id="profile-new-password"
            className="input-field px-md"
            type="password"
            autoComplete="new-password"
            value={formValues.newPassword}
            onChange={event => setField('newPassword', event.target.value)}
          />
          <p className="field-hint">Ít nhất 10 ký tự, có chữ hoa, chữ thường, số và ký tự đặc biệt.</p>
        </div>
        <div className="flex flex-col gap-xs">
          <label className="field-label" htmlFor="profile-code">
            Mã 2FA
          </label>
          <input
            id="profile-code"
            className="input-field px-md font-mono tracking-[0.3em]"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={formValues.code}
            onChange={event => setField('code', event.target.value.replace(/\D/g, ''))}
          />
        </div>
        {errorMessage && <Notice tone="bad">{errorMessage}</Notice>}
        <Notice tone="info">Đổi xong, mọi phiên đăng nhập khác bị thu hồi.</Notice>
        <button className="btn-primary w-full" disabled={isBusy}>
          {isBusy ? 'Đang lưu…' : 'Đổi mật khẩu'}
        </button>
      </form>
    </section>
  );
}

export function ProfilePage() {
  const { user } = useSession();
  const showToast = useToast();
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

  const copyFingerprint = async () => {
    try {
      await navigator.clipboard.writeText(keyFingerprint);
      showToast('Đã sao chép dấu vân tay.');
    } catch {
      showToast('Trình duyệt không cho sao chép, hãy bôi đen và sao chép tay.', 'bad');
    }
  };

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-lg">
      <section className="panel-card flex flex-wrap items-center justify-between gap-lg p-xl">
        <div className="flex items-center gap-lg">
          <span className="inline-flex h-20 w-20 shrink-0 items-center justify-center rounded-full bg-primary font-headline text-headline-lg text-on-primary ring-4 ring-emerald-surface">
            {initialsOf(user.displayName)}
          </span>
          <div className="flex flex-col gap-xs">
            <h1 className="page-title">{user.displayName}</h1>
            <p className="font-mono text-mono-sm text-on-surface-secondary">@{user.username}</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-sm">
          <span className="rounded-full border border-outline-strong bg-surface-subtle px-md py-xs font-label text-label-md text-on-surface">
            {ROLE_LABEL[user.role]}
          </span>
          {user.clearance && <Stamp level={user.clearance} />}
          <span className="inline-flex items-center gap-xs rounded-full border border-emerald-border bg-emerald-surface px-md py-xs font-label text-label-md text-emerald-dark">
            <Icon name="check_circle" className="text-label-md" />
            2FA đã bật
          </span>
        </div>
      </section>

      <div className="grid grid-cols-1 items-stretch gap-lg lg:grid-cols-2">
        <section className="panel-card flex flex-col gap-lg p-xl">
          <h2 className="section-title">Tài khoản</h2>
          <dl className="divide-y divide-outline font-body text-body-sm">
            <div className="flex items-center justify-between py-sm">
              <dt className="text-on-surface-secondary">Vai trò</dt>
              <dd className="font-title text-on-surface">{ROLE_LABEL[user.role]}</dd>
            </div>
            <div className="flex items-center justify-between py-sm">
              <dt className="text-on-surface-secondary">Cấp mật</dt>
              <dd>
                <Stamp level={user.clearance} />
              </dd>
            </div>
            <div className="flex items-center justify-between py-sm">
              <dt className="text-on-surface-secondary">2FA</dt>
              <dd className="font-title text-emerald-dark">Đã bật</dd>
            </div>
            {needsEncryptionKeys(user) && (
              <div className="flex items-center justify-between py-sm">
                <dt className="text-on-surface-secondary">Thiết bị hiện tại</dt>
                <dd className="font-title text-emerald-dark">Có khóa ECDH/ECDSA</dd>
              </div>
            )}
          </dl>
          {needsEncryptionKeys(user) && (
            <div className="flex flex-col gap-sm rounded-md border border-outline bg-surface-canvas p-md">
              <div className="flex items-center justify-between">
                <h3 className="font-label text-label-md text-on-surface-secondary">
                  Dấu vân tay khóa công khai
                </h3>
                <button
                  type="button"
                  aria-label="Sao chép dấu vân tay"
                  className="rounded p-xs text-primary hover:bg-surface-subtle"
                  onClick={copyFingerprint}
                  disabled={!keyFingerprint}
                >
                  <Icon name="content_copy" className="text-headline-md" />
                </button>
              </div>
              <code className="break-all font-mono text-mono-sm text-on-surface">
                {keyFingerprint || 'Đang tính…'}
              </code>
              <p className="font-label text-label-sm text-on-surface-secondary">
                So dãy này trực tiếp với đồng nghiệp để chắc server không tráo khóa.
              </p>
            </div>
          )}
        </section>
        <ChangePasswordForm user={user} />
      </div>
    </div>
  );
}
