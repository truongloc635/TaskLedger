// Hộp thông báo dùng chung (giao diện 2.0, bản mẫu: dải vàng cảnh báo, hộp đỏ lỗi, hộp xanh khóa).
// tone: info | warn | bad | ok | lock. Thay cho các lớp "note warn", "note bad"... của CSS cũ.
// role="alert" chỉ đặt cho lỗi (bad): trình đọc màn hình đọc ngay; loại khác không cắt ngang người dùng.
import { Icon } from './Icon.jsx';

const NOTICE_STYLE = {
  info: { icon: 'info', className: 'border-sky-border bg-sky-surface text-sky' },
  warn: { icon: 'warning', className: 'border-amber-border bg-amber-surface text-amber-dark' },
  bad: { icon: 'error', className: 'border-crimson-border bg-crimson-surface text-crimson-dark' },
  ok: { icon: 'check_circle', className: 'border-emerald-border bg-emerald-surface text-emerald-dark' },
  lock: { icon: 'lock', className: 'border-emerald-border bg-emerald-surface text-emerald-dark' },
};

export function Notice({ tone = 'info', icon, title, children, className = '' }) {
  const style = NOTICE_STYLE[tone];
  return (
    <div
      role={tone === 'bad' ? 'alert' : undefined}
      className={`flex items-start gap-sm rounded-sm border p-md ${style.className} ${tone === 'bad' ? 'bad' : ''} ${className}`}
    >
      <Icon name={icon ?? style.icon} className="mt-px shrink-0 text-headline-md" />
      <div className="flex min-w-0 flex-col gap-xs font-body text-body-sm">
        {title && <span className="font-title text-title-sm">{title}</span>}
        {children}
      </div>
    </div>
  );
}
