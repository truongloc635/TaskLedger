// Khung ứng dụng sau khi đăng nhập (M07-R01, R03): thanh trên đen và menu trái theo vai trò, như bản mẫu.
// Thanh trên luôn hiện tên, vai trò, cấp mật, ví và huy hiệu chế độ server (mục 5).
import { NavLink, Outlet } from 'react-router-dom';
import { useSession } from '../session.jsx';
import { useServerStatus } from '../serverStatus.jsx';
import { CLEARANCE_LABEL, ROLE_LABEL, shorten } from '../labels.js';

/** Menu theo vai trò, đúng như bản mẫu. */
const NAV_ITEMS_BY_ROLE = {
  ADMIN: [
    ['/quan-tri/tai-khoan', 'Tài khoản'],
    ['/quan-tri/nhat-ky', 'Nhật ký truy cập'],
    ['/quan-tri/an-ninh', 'Giám sát an ninh'],
    ['/ho-so', 'Hồ sơ'],
  ],
  LEADER: [
    ['/nhiem-vu', 'Nhiệm vụ'],
    ['/kho-luu-tru', 'Kho lưu trữ'],
    ['/ho-so', 'Hồ sơ'],
  ],
  STAFF: [
    ['/nhiem-vu', 'Nhiệm vụ'],
    ['/ho-so', 'Hồ sơ'],
  ],
};

export function Layout() {
  const { user, logout } = useSession();
  const { securityMode } = useServerStatus();

  return (
    <>
      <a className="skip" href="#noi-dung">
        Bỏ qua tới nội dung chính
      </a>
      <header className="top">
        <div className="brand">
          Task<span>Ledger</span>
        </div>
        <div className="who">
          <span className={'mode ' + securityMode}>
            {securityMode === 'VULNERABLE' ? 'Server: dễ bị tấn công' : 'Server: an toàn'}
          </span>
          <span className="chip">
            {user.displayName} · {ROLE_LABEL[user.role]}
            {user.clearance ? ' · ' + CLEARANCE_LABEL[user.clearance] : ''}
          </span>
          {user.role !== 'ADMIN' && (
            <span className="chip mono" style={{ fontSize: 12 }} title={user.wallet ?? undefined}>
              {user.wallet ? shorten(user.wallet) : 'Chưa có ví'}
            </span>
          )}
          <button
            type="button"
            className="btn ghost sm"
            style={{ color: '#f1ece4', borderColor: '#3d3832' }}
            onClick={logout}
          >
            Đăng xuất
          </button>
        </div>
      </header>
      <div className="layout">
        <nav className="nav" aria-label="Điều hướng">
          {NAV_ITEMS_BY_ROLE[user.role].map(([path, label]) => (
            // Bản mẫu tô đậm mục đang mở bằng aria-current=page; NavLink tự đặt đúng thuộc tính đó.
            <NavLink key={path} to={path} className="navlink">
              {label}
            </NavLink>
          ))}
        </nav>
        <main className="main" id="noi-dung" tabIndex={-1}>
          <Outlet />
        </main>
      </div>
    </>
  );
}
