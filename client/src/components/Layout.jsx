// Khung ứng dụng sau khi đăng nhập (M07-R01, R03). Giao diện 2.0 theo bản mẫu mới (sc_06, sc_13):
//   - Thanh trên (cao 60px, nền trắng): bên trái tên, vai trò, cấp mật; giữa là các phân hệ theo vai
//     trò; bên phải huy hiệu chế độ server (mục 5) và nút đăng xuất.
//   - Thanh bên trái (256px): các mục của phân hệ đang mở. Lãnh đạo có nút "Giao nhiệm vụ" trên cùng.
//     Màn hẹp (dưới 1024px) thì ẩn thanh bên, các phân hệ trên thanh trên vẫn đủ để đi lại.
// Menu chỉ để đi lại cho tiện: quyền thật do server kiểm ở MỌI API (App.jsx, RequireReady).
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import { useSession } from '../session.jsx';
import { useServerStatus } from '../serverStatus.jsx';
import { CLEARANCE_LABEL, ROLE_LABEL } from '../labels.js';
import { Icon } from './Icon.jsx';
import { initialsOf } from './Badges.jsx';

/** Phân hệ trên thanh trên, theo vai trò. `match`: đường dẫn bắt đầu bằng gì thì tô đậm phân hệ đó. */
const MODULES_BY_ROLE = {
  ADMIN: [
    {
      to: '/quan-tri/tai-khoan',
      match: '/quan-tri',
      icon: 'admin_panel_settings',
      label: 'Quản trị & An ninh',
    },
  ],
  LEADER: [
    { to: '/tong-quan', match: '/tong-quan', icon: 'calendar_month', label: 'Tổng quan' },
    { to: '/nhiem-vu', match: '/nhiem-vu', icon: 'check_box', label: 'Nhiệm vụ' },
    { to: '/kho-luu-tru', match: '/kho-luu-tru', icon: 'inventory_2', label: 'Kho lưu trữ' },
  ],
  STAFF: [
    { to: '/tong-quan', match: '/tong-quan', icon: 'calendar_month', label: 'Tổng quan' },
    { to: '/nhiem-vu', match: '/nhiem-vu', icon: 'check_box', label: 'Nhiệm vụ' },
  ],
};

/** Mục ở thanh bên, theo vai trò (giữ đúng các trang như menu cũ). */
const SIDEBAR_BY_ROLE = {
  ADMIN: {
    title: 'Quản trị hệ thống',
    items: [
      { to: '/quan-tri/tai-khoan', icon: 'manage_accounts', label: 'Tài khoản' },
      { to: '/quan-tri/nhat-ky', icon: 'history', label: 'Nhật ký truy cập' },
      { to: '/quan-tri/an-ninh', icon: 'security', label: 'Giám sát an ninh' },
      { to: '/quan-tri/toan-ven', icon: 'verified_user', label: 'Toàn vẹn nhật ký' }, // A GĐ7
      { to: '/quan-tri/ban-sao', icon: 'lan', label: 'Bản sao phi tập trung' }, // A GĐ4 bản sao
      { to: '/ho-so', icon: 'person', label: 'Hồ sơ' },
    ],
  },
  LEADER: {
    title: 'Quản lý nhiệm vụ',
    items: [
      { to: '/tong-quan', icon: 'calendar_month', label: 'Tổng quan & lịch' },
      { to: '/nhiem-vu', icon: 'inbox', label: 'Nhiệm vụ', end: true },
      { to: '/kho-luu-tru', icon: 'inventory_2', label: 'Kho lưu trữ' },
      { to: '/ho-so', icon: 'person', label: 'Hồ sơ' },
    ],
  },
  STAFF: {
    title: 'Nhiệm vụ của tôi',
    items: [
      { to: '/tong-quan', icon: 'calendar_month', label: 'Tổng quan & lịch' },
      { to: '/nhiem-vu', icon: 'inbox', label: 'Nhiệm vụ', end: true },
      { to: '/ho-so', icon: 'person', label: 'Hồ sơ' },
    ],
  },
};

function SecurityModePill({ securityMode }) {
  const isVulnerable = securityMode === 'VULNERABLE';
  return (
    <div
      role="status"
      className={`inline-flex shrink-0 items-center gap-sm rounded-full border px-md py-xs ${
        isVulnerable
          ? 'border-crimson-border bg-crimson-surface text-crimson-dark'
          : 'border-emerald-border bg-emerald-surface text-emerald-dark'
      }`}
    >
      <span
        className={`h-2 w-2 shrink-0 rounded-full ${isVulnerable ? 'bg-crimson' : 'bg-emerald'}`}
        aria-hidden="true"
      />
      <span className="whitespace-nowrap font-label text-label-md">
        {isVulnerable ? 'Server: dễ bị tấn công' : 'Server: an toàn'}
      </span>
    </div>
  );
}

export function Layout() {
  const { user, logout, isKeyUnlocked } = useSession();
  const { securityMode } = useServerStatus();
  const location = useLocation();
  const sidebar = SIDEBAR_BY_ROLE[user.role];
  const roleLine = ROLE_LABEL[user.role] + (user.clearance ? ' · ' + CLEARANCE_LABEL[user.clearance] : '');

  return (
    <div className="flex min-h-screen flex-col bg-surface-canvas">
      {/* Người dùng bàn phím, trình đọc màn hình nhảy thẳng vào nội dung, khỏi đi qua cả menu. */}
      <a
        className="absolute -top-16 left-sm z-50 rounded bg-primary px-md py-sm text-on-primary focus:top-sm"
        href="#noi-dung"
      >
        Bỏ qua tới nội dung chính
      </a>

      <header className="sticky top-0 z-30 flex h-topbar items-center justify-between gap-lg border-b border-outline bg-surface px-lg lg:px-xl">
        <Link
          to="/ho-so"
          className="flex shrink-0 items-center gap-md rounded px-sm py-xs transition-colors hover:bg-surface-subtle"
          aria-label={`Hồ sơ của ${user.displayName}`}
        >
          <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary font-label text-label-md text-on-primary">
            {initialsOf(user.displayName)}
          </span>
          <span className="hidden flex-col items-start text-left md:flex">
            <span className="font-title text-title-sm leading-tight text-on-surface">{user.displayName}</span>
            <span className="font-label text-label-md leading-tight text-on-surface-secondary">
              {roleLine}
            </span>
          </span>
        </Link>

        <nav className="flex h-topbar items-center gap-xs" aria-label="Điều hướng phân hệ chính">
          {MODULES_BY_ROLE[user.role].map(module => {
            const isActive = location.pathname.startsWith(module.match);
            return (
              <Link
                key={module.to}
                to={module.to}
                aria-current={isActive ? 'page' : undefined}
                className={`relative inline-flex h-topbar items-center gap-sm px-md transition-colors ${
                  isActive
                    ? 'text-primary'
                    : 'text-on-surface-secondary hover:bg-surface-canvas hover:text-on-surface'
                }`}
              >
                <Icon name={module.icon} filled={isActive} className="text-headline-md" />
                <span className="hidden font-label text-label-lg sm:inline">{module.label}</span>
                {isActive && (
                  <span
                    className="absolute bottom-0 left-md right-md h-0.5 rounded-full bg-primary"
                    aria-hidden="true"
                  />
                )}
              </Link>
            );
          })}
        </nav>

        <div className="flex shrink-0 items-center gap-md">
          <SecurityModePill securityMode={securityMode} />
          <button
            type="button"
            onClick={logout}
            className="inline-flex items-center gap-xs rounded px-sm py-xs font-label text-label-lg text-on-surface-secondary transition-colors hover:bg-surface-subtle hover:text-on-surface"
          >
            <Icon name="logout" className="text-headline-md" />
            <span className="hidden md:inline">Đăng xuất</span>
          </button>
        </div>
      </header>

      <div className="flex flex-1">
        <aside className="hidden w-sidebar shrink-0 flex-col justify-between gap-xl border-r border-outline bg-surface p-lg lg:flex">
          <div className="flex flex-col gap-xl">
            {user.role === 'LEADER' && (
              <Link to="/nhiem-vu/moi" className="btn-primary w-full">
                <Icon name="add" className="text-headline-md" />
                Giao nhiệm vụ
              </Link>
            )}
            <nav className="flex flex-col gap-xs" aria-label="Điều hướng">
              <p className="px-md pb-xs font-label text-label-sm uppercase tracking-wider text-on-surface-secondary">
                {sidebar.title}
              </p>
              {sidebar.items.map(item => (
                // NavLink tự đặt aria-current="page" cho mục đang mở; className nhận hàm để đổi màu theo đó.
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.end}
                  className={({ isActive }) =>
                    `flex w-full items-center gap-sm rounded px-md py-sm font-label text-label-lg transition-colors ${
                      isActive
                        ? 'bg-emerald-dark text-on-primary'
                        : 'text-on-surface-secondary hover:bg-surface-subtle hover:text-on-surface'
                    }`
                  }
                >
                  <Icon name={item.icon} className="text-headline-md" />
                  {item.label}
                </NavLink>
              ))}
            </nav>
          </div>

          {/* Quản trị viên không có khóa mã hóa (không đọc nội dung nhiệm vụ) nên không hiện ô này. */}
          {user.role !== 'ADMIN' && (
            <div className="border-t border-outline pt-lg">
              <div
                className={`flex items-center gap-sm rounded-sm border px-md py-sm ${
                  isKeyUnlocked
                    ? 'border-emerald-border bg-emerald-surface text-emerald-dark'
                    : 'border-amber-border bg-amber-surface text-amber-dark'
                }`}
              >
                <Icon name={isKeyUnlocked ? 'lock_open' : 'lock'} className="text-headline-md" />
                <span className="font-label text-label-md">
                  Khóa thiết bị: {isKeyUnlocked ? 'Đã mở' : 'Đang khóa'}
                </span>
              </div>
            </div>
          )}
        </aside>

        {/* min-w-0: bảng rộng cuộn ngang trong khung của nó, không đẩy cả trang tràn sang phải. */}
        <main
          className="mx-auto w-full min-w-0 max-w-[1440px] flex-1 p-lg lg:p-xl"
          id="noi-dung"
          tabIndex={-1}
        >
          <Outlet />
        </main>
      </div>
    </div>
  );
}
