// Bảng dữ liệu dùng chung. Giao diện 2.0 theo bản mẫu sc_06: khung trắng bo góc, hàng tiêu đề nền xám
// nhạt, kẻ ngang giữa các dòng, rê chuột đổi nền.
//
// Màn hình hẹp (M07-R12): bảng cuộn ngang trong khung (overflow-x-auto) thay vì tràn ra ngoài trang.
// `toolbar`: phần nằm trên bảng trong cùng khung (bộ lọc, sắp xếp), như bản mẫu.

/**
 * @param {{ columns: { key: string, label: string, render?: (row) => any, className?: string,
 *                      headerClassName?: string }[],
 *           rows: object[], rowKey?: (row) => string, onRowClick?: (row) => void, emptyText?: string,
 *           caption?: string, toolbar?: any, footer?: any }} props
 */
export function DataTable({
  columns,
  rows,
  rowKey = row => row.id,
  onRowClick,
  emptyText = 'Không có dữ liệu.',
  caption,
  toolbar = null,
  footer = null,
}) {
  return (
    <section className="flex flex-col overflow-hidden rounded-md border border-outline bg-surface shadow-[0_1px_3px_rgba(15,23,42,0.05),0_1px_2px_rgba(15,23,42,0.03)]">
      {toolbar && (
        <div className="flex flex-wrap items-center justify-between gap-md border-b border-outline px-lg py-md">
          {toolbar}
        </div>
      )}
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left">
          {caption && <caption className="sr-only">{caption}</caption>}
          <thead>
            <tr className="border-b border-outline bg-surface-canvas">
              {columns.map(column => (
                <th
                  key={column.key}
                  scope="col"
                  className={`px-lg py-md font-label text-label-md text-on-surface-secondary ${column.headerClassName ?? ''}`}
                >
                  {column.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-outline">
            {rows.map(row => (
              <tr
                key={rowKey(row)}
                className={`transition-colors hover:bg-surface-canvas ${onRowClick ? 'cursor-pointer' : ''}`}
                onClick={onRowClick ? () => onRowClick(row) : undefined}
              >
                {columns.map(column => (
                  <td
                    key={column.key}
                    className={`px-lg py-md align-middle font-body text-body-sm text-on-surface ${column.className ?? ''}`}
                  >
                    {column.render ? column.render(row) : row[column.key]}
                  </td>
                ))}
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td
                  colSpan={columns.length}
                  className="px-lg py-2xl text-center font-body text-body-md text-on-surface-secondary"
                >
                  {emptyText}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {footer && (
        <div className="flex flex-wrap items-center justify-between gap-md border-t border-outline px-lg py-md">
          {footer}
        </div>
      )}
    </section>
  );
}
