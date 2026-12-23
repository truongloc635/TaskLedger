// Bộ lọc dạng tab tròn và thanh chuyển trang (giao diện 2.0, bản mẫu sc_06, sc_12, sc_14). Nhiều màn
// danh sách dùng y hệt nhau nên gom về đây.
import { Icon } from './Icon.jsx';

/**
 * @param {{ filters: { key: string, label: string }[], activeKey: string, onChange: (key) => void,
 *           ariaLabel: string }} props
 * aria-pressed: nút bật/tắt, trình đọc màn hình đọc được nút nào đang chọn.
 */
export function FilterTabs({ filters, activeKey, onChange, ariaLabel }) {
  return (
    <div className="flex flex-wrap items-center gap-xs" role="group" aria-label={ariaLabel}>
      {filters.map(filter => {
        const isActive = activeKey === filter.key;
        return (
          <button
            key={filter.key}
            type="button"
            aria-pressed={isActive}
            className={`rounded-full px-md py-xs font-label text-label-md transition-colors ${
              isActive
                ? 'bg-primary text-on-primary'
                : 'bg-surface-subtle text-on-surface-secondary hover:text-on-surface'
            }`}
            onClick={() => onChange(filter.key)}
          >
            {filter.label}
          </button>
        );
      })}
    </div>
  );
}

/** Thanh chuyển trang. Chỉ một trang thì không hiện gì (trả null). */
export function Pagination({ page, pageCount, total, unit = 'mục', onChange }) {
  if (pageCount <= 1) return null;
  return (
    <>
      <span className="font-label text-label-md text-on-surface-secondary">
        Trang {page}/{pageCount} · {total} {unit}
      </span>
      <div className="flex items-center gap-sm">
        <button
          type="button"
          className="btn-secondary btn-sm"
          disabled={page <= 1}
          onClick={() => onChange(page - 1)}
        >
          <Icon name="chevron_left" className="text-body-md" />
          Trang trước
        </button>
        <button
          type="button"
          className="btn-secondary btn-sm"
          disabled={page >= pageCount}
          onClick={() => onChange(page + 1)}
        >
          Trang sau
          <Icon name="chevron_right" className="text-body-md" />
        </button>
      </div>
    </>
  );
}
