// Nhãn nhỏ dùng khắp nơi. Giao diện 2.0 theo bản mẫu sc_06: Stamp là nhãn cấp mật (icon + màu theo độ
// mật), Pill là trạng thái nhiệm vụ (chấm màu + chữ). Màu đặt ở MỘT chỗ này để cùng một trạng thái
// không bao giờ có hai màu ở hai màn hình.
import { CLEARANCE_LABEL, STATUS_LABEL } from '../labels.js';
import { Icon } from './Icon.jsx';

const BADGE_BASE =
  'inline-flex items-center gap-xs whitespace-nowrap rounded-full border px-md py-xs font-label text-label-md';

/** Cấp mật: Tuyệt mật đỏ (khiên đặc), Tối mật vàng (khiên), Mật xám (ổ khóa). */
const CLEARANCE_STYLE = {
  3: {
    icon: 'verified_user',
    filled: true,
    className: 'border-crimson-border bg-crimson-surface text-crimson-dark',
  },
  2: { icon: 'shield', filled: false, className: 'border-amber-border bg-amber-surface text-amber-dark' },
  1: {
    icon: 'lock',
    filled: false,
    className: 'border-outline-strong bg-surface-subtle text-slate-badge-text',
  },
};

export function Stamp({ level }) {
  if (!level) return <span className="text-on-surface-muted">—</span>;
  const style = CLEARANCE_STYLE[level];
  return (
    <span className={`${BADGE_BASE} ${style.className}`}>
      <Icon name={style.icon} filled={style.filled} className="text-label-md" />
      {CLEARANCE_LABEL[level]}
    </span>
  );
}

/** Trạng thái: chấm tròn cùng màu với chữ, như bản mẫu. */
const STATUS_STYLE = {
  ASSIGNED: { dot: 'bg-sky', className: 'border-sky-border bg-sky-surface text-sky' },
  IN_PROGRESS: { dot: 'bg-amber', className: 'border-amber-border bg-amber-surface text-amber-dark' },
  SUBMITTED: { dot: 'bg-indigo', className: 'border-outline bg-indigo-surface text-indigo' },
  COMPLETED: { dot: 'bg-emerald', className: 'border-emerald-border bg-emerald-surface text-emerald-dark' },
  CANCELLED: {
    dot: 'bg-on-surface-muted',
    className: 'border-outline bg-surface-subtle text-on-surface-secondary',
  },
};

export function Pill({ status }) {
  const style = STATUS_STYLE[status] ?? STATUS_STYLE.CANCELLED;
  return (
    <span className={`${BADGE_BASE} ${style.className}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${style.dot}`} aria-hidden="true" />
      {STATUS_LABEL[status] ?? status}
    </span>
  );
}

/** Nhãn cảnh báo nhỏ (Quá hạn, Có phản hồi, Làm lại ×2). tone: crimson | amber | neutral. */
const FLAG_TONE = {
  crimson: 'border-crimson-border bg-crimson-surface text-crimson-dark',
  amber: 'border-amber-border bg-amber-surface text-amber-dark',
  neutral: 'border-outline bg-surface-subtle text-on-surface-secondary',
};

export function Flag({ tone = 'crimson', icon, children }) {
  return (
    <span
      className={`inline-flex items-center gap-xs whitespace-nowrap rounded-full border px-sm py-xs font-label text-label-sm ${FLAG_TONE[tone]}`}
    >
      {icon && <Icon name={icon} className="text-label-md" />}
      {children}
    </span>
  );
}

/** Ô tròn chữ viết tắt tên người ("Trần Quốc Bảo" -> "QB"). */
export function initialsOf(displayName = '') {
  const words = displayName.trim().split(/\s+/).filter(Boolean);
  return words
    .slice(-2)
    .map(word => word[0])
    .join('')
    .toUpperCase();
}

export function Avatar({ name, size = 'sm' }) {
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center rounded-full bg-sky-surface font-label text-label-sm text-sky ${
        size === 'sm' ? 'h-7 w-7' : 'h-9 w-9'
      }`}
      aria-hidden="true"
    >
      {initialsOf(name)}
    </span>
  );
}
