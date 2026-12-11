// Nhãn nhỏ dùng khắp nơi (M07-R01): Stamp là con dấu cấp mật như trên bìa hồ sơ, Pill là trạng thái.
import { CLEARANCE_LABEL, STATUS_LABEL } from '../labels.js';

/** Con dấu cấp mật: Mật (đen), Tối mật (vàng), Tuyệt mật (đỏ nền). */
export function Stamp({ level }) {
  if (!level) return <span className="muted">—</span>;
  return <span className={'stamp c' + level}>{CLEARANCE_LABEL[level]}</span>;
}

/** Trạng thái nhiệm vụ, mỗi trạng thái một màu như bản mẫu. */
export function Pill({ status }) {
  return <span className={'pill ' + status}>{STATUS_LABEL[status] ?? status}</span>;
}
