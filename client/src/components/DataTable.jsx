// Bảng dữ liệu dùng chung (M07-R01).
//
// Trên màn hình hẹp (dưới 600 px, M07-R12), CSS "stack" của bản mẫu biến mỗi dòng thành một khối và
// hiện tên cột trước mỗi ô bằng thuộc tính data-l. Bản mẫu điền data-l bằng MutationObserver; ở đây
// React biết sẵn tên cột nên điền thẳng khi render.

/**
 * @param {{ columns: { key: string, label: string, render?: (row) => any, className?: string }[],
 *           rows: object[], rowKey?: (row) => string, onRowClick?: (row) => void, emptyText?: string,
 *           stack?: boolean, caption?: string }} props
 */
export function DataTable({
  columns,
  rows,
  rowKey = row => row.id,
  onRowClick,
  emptyText = 'Không có dữ liệu.',
  stack = true,
  caption,
}) {
  return (
    <div className="tablebox scroll">
      <table className={stack ? 'stack' : undefined}>
        {caption && <caption className="sr-only">{caption}</caption>}
        <thead>
          <tr>
            {columns.map(column => (
              <th key={column.key} scope="col">
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(row => (
            <tr
              key={rowKey(row)}
              className={onRowClick ? 'click' : undefined}
              onClick={onRowClick ? () => onRowClick(row) : undefined}
            >
              {columns.map(column => (
                <td key={column.key} data-l={column.label} className={column.className}>
                  {column.render ? column.render(row) : row[column.key]}
                </td>
              ))}
            </tr>
          ))}
          {rows.length === 0 && (
            <tr>
              <td colSpan={columns.length} className="muted" style={{ padding: 24 }}>
                {emptyText}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
