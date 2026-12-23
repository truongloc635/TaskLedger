// Giao diện 2.0: khung chung của SC01–SC04 (chưa vào ứng dụng), theo bản mẫu mới.
// Bên trái: nền xanh navy, thẻ "kính mờ" giới thiệu bảo mật và 3 điểm nổi bật. Bên phải: thẻ form.
// Bốn màn chỉ khác dòng chữ trong thẻ kính mờ (cardTitle, cardDetail), nên truyền vào bằng props thay
// vì chép bốn lần.
import { Icon } from '../components/Icon.jsx';

const TRUST_HIGHLIGHTS = [
  'Mã hóa trên trình duyệt trước khi rời thiết bị',
  'Nhật ký chỉ-thêm chống sửa đổi và giả mạo',
  'Khóa mật mã gắn chặt với trình duyệt thiết bị',
];

/** Lưới ô vuông mờ trên nền navy (chỉ trang trí). */
function GridPattern() {
  return (
    <svg
      className="pointer-events-none absolute inset-0 h-full w-full opacity-10"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <defs>
        <pattern id="navy-grid" width="40" height="40" patternUnits="userSpaceOnUse">
          <path d="M 40 0 L 0 0 0 40" fill="none" stroke="currentColor" strokeWidth="1" />
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill="url(#navy-grid)" />
    </svg>
  );
}

/** Logo TaskLedger 2.0, dùng cả ở khung ứng dụng. `light`: chữ trắng trên nền tối. */
export function BrandMark({ light = true }) {
  return (
    <div className="flex items-center gap-md">
      <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded border border-emerald-border bg-emerald-dark text-on-primary">
        <Icon name="verified_user" filled className="text-headline-md" />
      </span>
      <div className="flex items-center gap-sm">
        <span
          className={`font-headline text-headline-md tracking-tight ${light ? 'text-on-primary' : 'text-on-surface'}`}
        >
          TaskLedger
        </span>
        <span
          className={`rounded-full px-sm py-xs font-label text-label-sm ${
            light
              ? 'border border-outline/20 bg-surface/10 text-emerald-border'
              : 'border border-emerald-border bg-emerald-surface text-emerald-dark'
          }`}
        >
          2.0
        </span>
      </div>
    </div>
  );
}

export function AuthShell({
  children,
  cardTitle = 'Nhiệm vụ mật · Mã hóa đầu-cuối',
  cardIcon = 'lock',
  cardDetail = 'cipher: AES-256-GCM · sig: ECDSA P-256',
  wide = false,
}) {
  return (
    <div className="grid min-h-screen grid-cols-1 bg-surface-canvas lg:grid-cols-12">
      <aside className="relative flex flex-col justify-between overflow-hidden bg-gradient-to-br from-primary-hover to-primary p-2xl text-on-primary lg:col-span-6 lg:min-h-screen">
        <GridPattern />
        <header className="relative z-10">
          <BrandMark />
        </header>

        <div className="relative z-10 my-auto flex max-w-lg flex-col gap-xl py-2xl">
          <div className="flex flex-col gap-lg rounded-lg border border-outline/20 bg-surface/10 p-xl shadow-[0_16px_40px_-8px_rgba(15,23,42,0.28)]">
            <div className="flex items-center justify-between gap-sm">
              <span className="inline-flex items-center gap-xs rounded-full border border-emerald-border bg-emerald-dark px-md py-xs text-on-primary">
                <Icon name="encrypted" className="text-label-md" />
                <span className="font-label text-label-md">Bảo mật đầu-cuối (E2EE)</span>
              </span>
              <span className="font-mono text-mono-sm text-emerald-border">AES-256 · ECDSA</span>
            </div>
            <div className="flex flex-col gap-sm rounded-md border border-outline/15 bg-primary-hover/80 p-lg">
              <div className="flex items-center justify-between gap-sm">
                <span className="font-title text-title-sm text-on-primary">{cardTitle}</span>
                <Icon name={cardIcon} className="text-headline-md text-emerald-border" />
              </div>
              <p className="font-mono text-mono-sm text-outline-strong">{cardDetail}</p>
            </div>
          </div>

          <div className="flex flex-col gap-lg">
            <h2 className="text-balance font-headline text-headline-lg text-on-primary">
              Quản lý nhiệm vụ bảo mật tuyệt đối
            </h2>
            <ul className="flex flex-col gap-md">
              {TRUST_HIGHLIGHTS.map(text => (
                <li key={text} className="flex items-center gap-sm">
                  <Icon
                    name="check_circle"
                    filled
                    className="shrink-0 text-headline-md text-emerald-border"
                  />
                  <span className="font-body text-body-md text-outline-strong">{text}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>

        <footer className="relative z-10 flex items-center justify-between gap-md border-t border-outline/15 pt-lg">
          <span className="font-label text-label-md text-outline-strong">
            Hệ thống quản lý nhiệm vụ nội bộ
          </span>
          <span className="font-mono text-mono-sm text-outline-strong">TLS 1.3</span>
        </footer>
      </aside>

      <main className="flex items-center justify-center bg-surface-canvas p-xl lg:col-span-6 lg:min-h-screen lg:p-2xl">
        <section
          className={`flex w-full flex-col gap-xl rounded-lg border border-outline bg-surface p-2xl shadow-[0_16px_40px_-8px_rgba(15,23,42,0.14)] ${
            wide ? 'max-w-lg' : 'max-w-md'
          }`}
        >
          {children}
        </section>
      </main>
    </div>
  );
}

/** Hộp báo lỗi đỏ dùng chung cho các form SC01–SC04. `extra`: phần phụ bên phải (ví dụ đồng hồ khóa). */
export function AuthError({ message, extra = null }) {
  if (!message) return null;
  return (
    <div
      role="alert"
      className="flex items-center justify-between gap-sm rounded-sm border border-crimson-border bg-crimson-surface p-md"
    >
      <div className="flex items-center gap-sm">
        <Icon name="error" className="shrink-0 text-headline-md text-crimson" />
        <span className="font-body text-body-sm text-crimson-dark">{message}</span>
      </div>
      {extra}
    </div>
  );
}
