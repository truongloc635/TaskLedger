// SC13 Quản lý tài khoản (Quản trị viên, M02-R11, M07-R11).
//
// Quản trị viên quản lý tài khoản nhưng KHÔNG đọc được nội dung nhiệm vụ: không có khóa nhiệm vụ nào.
// Hạ cấp mật một người đang tham gia nhiệm vụ cấp cao hơn bị server từ chối (M02-R12); màn hình hiện
// danh sách nhiệm vụ đó (chỉ mã và cấp mật, vì tiêu đề là bản mã).
import { useCallback, useEffect, useState } from 'react';
import { api, apiErrorCode, apiErrorMessage } from '../api/client.js';
import { useSession } from '../session.jsx';
import { useToast } from '../components/Toast.jsx';
import { Modal } from '../components/Modal.jsx';
import { DataTable } from '../components/DataTable.jsx';
import { CLEARANCE_LABEL, ROLE_LABEL, formatDateTime, shorten } from '../labels.js';

const USERNAME_PATTERN = /^[a-z0-9_.]{4,32}$/;

/** Hộp tạo tài khoản: kiểm như server (createUserSchema) để báo lỗi ngay. */
function CreateUserModal({ onClose, onCreated }) {
  const [values, setValues] = useState({ username: '', displayName: '', role: 'STAFF', clearance: 1 });
  const [errorMessage, setErrorMessage] = useState('');
  const [isBusy, setIsBusy] = useState(false);

  const setField = (fieldName, value) => {
    setValues(current => ({ ...current, [fieldName]: value }));
    setErrorMessage('');
  };

  const submit = async event => {
    event.preventDefault();
    if (!USERNAME_PATTERN.test(values.username))
      return setErrorMessage('Tên đăng nhập 4–32 ký tự a-z, 0-9, dấu chấm hoặc gạch dưới.');
    if (!values.displayName.trim()) return setErrorMessage('Nhập họ tên.');
    setIsBusy(true);
    try {
      const { data } = await api.post('/admin/users', {
        username: values.username,
        displayName: values.displayName.trim(),
        role: values.role,
        clearance: values.role === 'ADMIN' ? null : values.clearance,
      });
      onCreated(data);
    } catch (error) {
      setErrorMessage(apiErrorMessage(error));
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <Modal title="Tạo tài khoản" onClose={onClose}>
      <form onSubmit={submit} noValidate>
        <label className="f" htmlFor="new-user-username">
          Tên đăng nhập
        </label>
        <input
          id="new-user-username"
          value={values.username}
          onChange={event => setField('username', event.target.value.toLowerCase())}
          autoComplete="off"
          autoFocus
        />
        <label className="f" htmlFor="new-user-name">
          Họ tên
        </label>
        <input
          id="new-user-name"
          value={values.displayName}
          onChange={event => setField('displayName', event.target.value)}
        />
        <div className="two">
          <div>
            <label className="f" htmlFor="new-user-role">
              Vai trò
            </label>
            <select
              id="new-user-role"
              value={values.role}
              onChange={event => setField('role', event.target.value)}
            >
              <option value="STAFF">Nhân viên</option>
              <option value="LEADER">Lãnh đạo</option>
              <option value="ADMIN">Quản trị viên</option>
            </select>
          </div>
          {values.role !== 'ADMIN' && (
            <div>
              <label className="f" htmlFor="new-user-clearance">
                Cấp mật
              </label>
              <select
                id="new-user-clearance"
                value={values.clearance}
                onChange={event => setField('clearance', Number(event.target.value))}
              >
                {[1, 2, 3].map(level => (
                  <option key={level} value={level}>
                    {CLEARANCE_LABEL[level]}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
        {errorMessage && (
          <div className="err" role="alert">
            {errorMessage}
          </div>
        )}
        <div className="acts">
          <button type="button" className="btn ghost" onClick={onClose}>
            Quay lại
          </button>
          <button className="btn" disabled={isBusy}>
            Tạo
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** Mật khẩu tạm chỉ hiện MỘT lần (server không lưu bản rõ, không xem lại được). */
function TemporaryPasswordModal({ username, temporaryPassword, onClose }) {
  return (
    <Modal title="Mật khẩu tạm" onClose={onClose}>
      <p>
        Mật khẩu tạm cho <b>{username}</b>. Chỉ hiện một lần; người dùng bắt buộc đổi ở lần đăng nhập đầu.
      </p>
      <div className="note mono" style={{ fontSize: 18, wordBreak: 'break-all' }}>
        {temporaryPassword}
      </div>
      <p className="small muted" style={{ marginTop: 8 }}>
        Đặt lại mật khẩu không đụng tới khóa mã hóa của người dùng.
      </p>
      <div className="acts">
        <button className="btn" onClick={onClose}>
          Đã ghi lại
        </button>
      </div>
    </Modal>
  );
}

/**
 * Xác nhận cấp lại khóa (A GĐ10). Không làm lại được, và người dùng mất quyền đọc nhiệm vụ cũ, nên phải
 * hỏi lại bằng hộp thoại nói rõ hậu quả, không bấm một phát là chạy.
 */
function ResetKeysModal({ targetUser, onConfirm, onClose }) {
  const [isBusy, setIsBusy] = useState(false);
  const confirm = async () => {
    setIsBusy(true);
    await onConfirm();
    setIsBusy(false);
  };
  return (
    <Modal title="Cấp lại khóa" onClose={onClose}>
      <p>
        Cấp lại khóa cho <b>{targetUser.displayName}</b> ({targetUser.username}) khi người này mất thiết bị
        hoặc đã xóa dữ liệu trình duyệt.
      </p>
      <div className="note warn">
        Khóa cũ bị bỏ và không khôi phục được: người dùng <b>không đọc được các nhiệm vụ đã nhận trước đây</b>
        . Lần đăng nhập sau, họ tạo khóa mới trên thiết bị đang dùng; nhiệm vụ giao từ đó trở đi đọc bình
        thường. Mọi phiên đăng nhập của họ bị kết thúc ngay.
      </div>
      <p className="small muted" style={{ marginTop: 8 }}>
        Quản trị viên không đọc được gì thêm: khóa mới do người dùng tự sinh trên máy của họ. Chữ ký cũ trong
        lịch sử nhiệm vụ vẫn kiểm được bằng khóa cũ.
      </p>
      <div className="acts">
        <button className="btn ghost" onClick={onClose} disabled={isBusy}>
          Hủy
        </button>
        <button className="btn danger" onClick={confirm} disabled={isBusy}>
          {isBusy ? 'Đang cấp lại…' : 'Cấp lại khóa'}
        </button>
      </div>
    </Modal>
  );
}

function UserStatus({ user }) {
  if (user.status === 'LOCKED') return <span className="flag">Khóa hẳn</span>;
  if (user.status === 'DISABLED') return <span className="flag n">Vô hiệu hóa</span>;
  return (
    <>
      {user.lockedUntil ? (
        <span className="flag">
          Khóa tới{' '}
          {new Date(user.lockedUntil).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}
        </span>
      ) : (
        <span className="ok-t small">Hoạt động</span>
      )}
      {user.failedLoginCount > 0 && <div className="small muted">Sai {user.failedLoginCount} lần</div>}
      {user.mustChangePassword && <div className="small muted">Chưa đổi mật khẩu tạm</div>}
    </>
  );
}

export function AdminUsersPage() {
  const { user: me } = useSession();
  const showToast = useToast();
  const [filters, setFilters] = useState({ q: '', role: '', status: '' });
  const [page, setPage] = useState(1);
  const [userData, setUserData] = useState({ items: [], total: 0, pageSize: 50 });
  const [blockingMessage, setBlockingMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [isCreating, setIsCreating] = useState(false);
  const [temporaryPasswordInfo, setTemporaryPasswordInfo] = useState(null);
  const [resetKeysTarget, setResetKeysTarget] = useState(null);

  const loadUsers = useCallback(async () => {
    try {
      const { data } = await api.get('/admin/users', {
        params: {
          page,
          q: filters.q.trim() || undefined,
          role: filters.role || undefined,
          status: filters.status || undefined,
        },
      });
      setUserData(data);
      setErrorMessage('');
    } catch (error) {
      setErrorMessage(apiErrorMessage(error));
    }
  }, [page, filters]);

  useEffect(() => {
    loadUsers();
  }, [loadUsers]);

  /** Mọi thao tác trên một tài khoản: gọi API, báo kết quả, tải lại bảng. */
  const runUserAction = async (request, successMessage) => {
    setBlockingMessage('');
    try {
      const { data } = await request();
      if (data.temporaryPassword) {
        setTemporaryPasswordInfo({ username: data.user.username, temporaryPassword: data.temporaryPassword });
      }
      showToast(successMessage);
      loadUsers();
    } catch (error) {
      if (apiErrorCode(error) === 'OPEN_TASKS_ABOVE_CLEARANCE') {
        const blockingTasks = error.response.data.error.tasks ?? [];
        setBlockingMessage(
          `${apiErrorMessage(error)} Cần đóng hoặc đổi thành viên của: ` +
            blockingTasks
              .map(task => `nhiệm vụ ${shorten(task.id, 8, 4)} (${CLEARANCE_LABEL[task.classification]})`)
              .join(', ') +
            '.',
        );
      } else {
        showToast(apiErrorMessage(error), 'bad');
      }
    }
  };

  const changeClearance = (targetUser, newClearance) =>
    runUserAction(
      () => api.patch(`/admin/users/${targetUser.id}`, { clearance: newClearance }),
      `Đã đổi cấp mật của ${targetUser.username} thành ${CLEARANCE_LABEL[newClearance]}.`,
    );

  const toggleDisabled = targetUser =>
    runUserAction(
      () =>
        api.patch(`/admin/users/${targetUser.id}`, {
          status: targetUser.status === 'DISABLED' ? 'ACTIVE' : 'DISABLED',
        }),
      targetUser.status === 'DISABLED'
        ? `Đã kích hoạt ${targetUser.username}.`
        : `Đã vô hiệu hóa ${targetUser.username}; mọi phiên của người này bị thu hồi.`,
    );

  const pageCount = Math.max(1, Math.ceil(userData.total / userData.pageSize));
  const setFilter = (filterName, value) => {
    setFilters(current => ({ ...current, [filterName]: value }));
    setPage(1);
  };

  return (
    <>
      <div className="head">
        <div>
          <h1>Tài khoản</h1>
          <div className="muted">Quản trị viên không đọc được nội dung nhiệm vụ, form hay chat.</div>
        </div>
        <button className="btn" onClick={() => setIsCreating(true)}>
          Tạo tài khoản
        </button>
      </div>

      <div className="row" style={{ marginBottom: 12 }}>
        <input
          placeholder="Tìm theo tên đăng nhập hoặc họ tên"
          aria-label="Tìm tài khoản"
          value={filters.q}
          onChange={event => setFilter('q', event.target.value)}
          style={{ maxWidth: 300 }}
        />
        <select
          aria-label="Lọc vai trò"
          value={filters.role}
          onChange={event => setFilter('role', event.target.value)}
          style={{ width: 'auto' }}
        >
          <option value="">Mọi vai trò</option>
          {Object.entries(ROLE_LABEL).map(([roleKey, roleLabel]) => (
            <option key={roleKey} value={roleKey}>
              {roleLabel}
            </option>
          ))}
        </select>
        <select
          aria-label="Lọc trạng thái"
          value={filters.status}
          onChange={event => setFilter('status', event.target.value)}
          style={{ width: 'auto' }}
        >
          <option value="">Mọi trạng thái</option>
          <option value="ACTIVE">Hoạt động</option>
          <option value="LOCKED">Khóa hẳn</option>
          <option value="DISABLED">Vô hiệu hóa</option>
        </select>
      </div>

      {(blockingMessage || errorMessage) && (
        <div className="note bad" role="alert" style={{ marginBottom: 12 }}>
          {blockingMessage || errorMessage}
        </div>
      )}

      <DataTable
        caption="Danh sách tài khoản"
        rows={userData.items}
        columns={[
          {
            key: 'name',
            label: 'Người dùng',
            render: targetUser => (
              <>
                <b>{targetUser.displayName}</b>
                <div className="small muted">{targetUser.username}</div>
              </>
            ),
          },
          { key: 'role', label: 'Vai trò', render: targetUser => ROLE_LABEL[targetUser.role] },
          {
            key: 'clearance',
            label: 'Cấp mật',
            render: targetUser =>
              targetUser.role === 'ADMIN' ? (
                '—'
              ) : (
                <select
                  value={targetUser.clearance}
                  onChange={event => changeClearance(targetUser, Number(event.target.value))}
                  style={{ width: 'auto', minWidth: 110 }}
                  aria-label={`Cấp mật của ${targetUser.displayName}`}
                >
                  {[1, 2, 3].map(level => (
                    <option key={level} value={level}>
                      {CLEARANCE_LABEL[level]}
                    </option>
                  ))}
                </select>
              ),
          },
          { key: 'status', label: 'Trạng thái', render: targetUser => <UserStatus user={targetUser} /> },
          {
            key: 'lastLoginAt',
            label: 'Đăng nhập cuối',
            render: targetUser => formatDateTime(targetUser.lastLoginAt),
          },
          {
            key: 'actions',
            label: 'Thao tác',
            render: targetUser => (
              <div className="row">
                {(targetUser.status === 'LOCKED' || targetUser.lockedUntil) && (
                  <button
                    className="btn sm"
                    onClick={() =>
                      runUserAction(
                        () => api.post(`/admin/users/${targetUser.id}/unlock`),
                        `Đã mở khóa ${targetUser.username}.`,
                      )
                    }
                  >
                    Mở khóa
                  </button>
                )}
                {targetUser.id !== me.id && targetUser.status !== 'LOCKED' && (
                  <button className="btn ghost sm" onClick={() => toggleDisabled(targetUser)}>
                    {targetUser.status === 'DISABLED' ? 'Kích hoạt' : 'Vô hiệu hóa'}
                  </button>
                )}
                <button
                  className="btn ghost sm"
                  onClick={() =>
                    runUserAction(
                      () => api.post(`/admin/users/${targetUser.id}/reset-password`),
                      `Đã đặt lại mật khẩu cho ${targetUser.username}.`,
                    )
                  }
                >
                  Đặt lại mật khẩu
                </button>
                {targetUser.role !== 'ADMIN' && targetUser.hasKeys && (
                  <button className="btn ghost sm" onClick={() => setResetKeysTarget(targetUser)}>
                    Cấp lại khóa
                  </button>
                )}
              </div>
            ),
          },
        ]}
      />

      {pageCount > 1 && (
        <div className="row" style={{ justifyContent: 'center', marginTop: 12 }}>
          <button className="btn ghost sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>
            ← Trang trước
          </button>
          <span className="small muted">
            Trang {page}/{pageCount}
          </span>
          <button className="btn ghost sm" disabled={page >= pageCount} onClick={() => setPage(page + 1)}>
            Trang sau →
          </button>
        </div>
      )}

      {isCreating && (
        <CreateUserModal
          onClose={() => setIsCreating(false)}
          onCreated={data => {
            setIsCreating(false);
            setTemporaryPasswordInfo({
              username: data.user.username,
              temporaryPassword: data.temporaryPassword,
            });
            loadUsers();
          }}
        />
      )}
      {temporaryPasswordInfo && (
        <TemporaryPasswordModal {...temporaryPasswordInfo} onClose={() => setTemporaryPasswordInfo(null)} />
      )}
      {resetKeysTarget && (
        <ResetKeysModal
          targetUser={resetKeysTarget}
          onClose={() => setResetKeysTarget(null)}
          onConfirm={async () => {
            await runUserAction(
              () => api.post(`/admin/users/${resetKeysTarget.id}/reset-keys`),
              `Đã cấp lại khóa cho ${resetKeysTarget.username}. Lần đăng nhập sau họ sẽ tạo khóa mới.`,
            );
            setResetKeysTarget(null);
          }}
        />
      )}
    </>
  );
}
