// SC14 Nhật ký truy cập (Quản trị viên, M02-R09): chỉ đọc. Server không có API sửa hay xóa nhật ký;
// MySQL tự xóa bản ghi quá 90 ngày.
import { useCallback, useEffect, useState } from 'react';
import { api, apiErrorMessage } from '../api/client.js';
import { DataTable } from '../components/DataTable.jsx';
import { ACCESS_EVENT_LABEL, formatDateTime } from '../labels.js';

/** Ô type="date" ("2026-12-11", giờ máy) ra ISO để gửi server; `to` lấy hết ngày đó. */
const dateInputToIso = (dateText, isEndOfDay) => {
  if (!dateText) return undefined;
  const date = new Date(`${dateText}T00:00:00`);
  if (isEndOfDay) date.setDate(date.getDate() + 1);
  return date.toISOString();
};

export function AdminLogsPage() {
  const [filters, setFilters] = useState({ event: '', fromDate: '', toDate: '' });
  const [page, setPage] = useState(1);
  const [logData, setLogData] = useState({ items: [], total: 0, pageSize: 50 });
  const [errorMessage, setErrorMessage] = useState('');
  const [isLoading, setIsLoading] = useState(true);

  const loadLogs = useCallback(async () => {
    setIsLoading(true);
    try {
      const { data } = await api.get('/admin/access-logs', {
        params: {
          page,
          event: filters.event || undefined,
          from: dateInputToIso(filters.fromDate, false),
          to: dateInputToIso(filters.toDate, true),
        },
      });
      setLogData(data);
      setErrorMessage('');
    } catch (error) {
      setErrorMessage(apiErrorMessage(error));
    } finally {
      setIsLoading(false);
    }
  }, [page, filters]);

  useEffect(() => {
    loadLogs();
  }, [loadLogs]);

  const setFilter = (filterName, value) => {
    setFilters(current => ({ ...current, [filterName]: value }));
    setPage(1);
  };
  const pageCount = Math.max(1, Math.ceil(logData.total / logData.pageSize));

  return (
    <>
      <div className="head">
        <div>
          <h1>Nhật ký truy cập</h1>
          <div className="muted">Chỉ đọc, không có API sửa hay xóa. Tự xóa sau 90 ngày.</div>
        </div>
      </div>

      <div className="row" style={{ marginBottom: 12, alignItems: 'flex-end' }}>
        <div>
          <label className="f" htmlFor="log-event" style={{ marginTop: 0 }}>
            Sự kiện
          </label>
          <select
            id="log-event"
            value={filters.event}
            onChange={event => setFilter('event', event.target.value)}
            style={{ width: 'auto' }}
          >
            <option value="">Mọi sự kiện</option>
            {Object.entries(ACCESS_EVENT_LABEL).map(([eventKey, eventLabel]) => (
              <option key={eventKey} value={eventKey}>
                {eventLabel}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="f" htmlFor="log-from" style={{ marginTop: 0 }}>
            Từ ngày
          </label>
          <input
            id="log-from"
            type="date"
            value={filters.fromDate}
            onChange={event => setFilter('fromDate', event.target.value)}
            style={{ width: 'auto' }}
          />
        </div>
        <div>
          <label className="f" htmlFor="log-to" style={{ marginTop: 0 }}>
            Đến ngày
          </label>
          <input
            id="log-to"
            type="date"
            value={filters.toDate}
            onChange={event => setFilter('toDate', event.target.value)}
            style={{ width: 'auto' }}
          />
        </div>
      </div>

      {errorMessage && (
        <div className="note bad" role="alert" style={{ marginBottom: 12 }}>
          {errorMessage}
        </div>
      )}

      <DataTable
        caption="Nhật ký truy cập"
        rows={logData.items}
        emptyText={isLoading ? 'Đang tải…' : 'Không có bản ghi.'}
        columns={[
          {
            key: 'createdAt',
            label: 'Thời gian',
            render: logEntry => (
              <span style={{ whiteSpace: 'nowrap' }}>{formatDateTime(logEntry.createdAt)}</span>
            ),
          },
          { key: 'username', label: 'Người dùng', render: logEntry => logEntry.username ?? '—' },
          {
            key: 'event',
            label: 'Sự kiện',
            render: logEntry => (
              <span className={/FAIL|LOCK/.test(logEntry.event) ? 'bad-t' : undefined}>
                {ACCESS_EVENT_LABEL[logEntry.event] ?? logEntry.event}
              </span>
            ),
          },
          {
            key: 'target',
            label: 'Đối tượng',
            render: logEntry => <span style={{ wordBreak: 'break-all' }}>{logEntry.target ?? '—'}</span>,
          },
          { key: 'ip', label: 'IP', className: 'mono' },
        ]}
      />

      <div className="row" style={{ justifyContent: 'space-between', marginTop: 8 }}>
        <span className="small muted">
          {logData.total} bản ghi, {logData.pageSize} mỗi trang.
        </span>
        {pageCount > 1 && (
          <div className="row">
            <button className="btn ghost sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>
              ← Mới hơn
            </button>
            <span className="small muted">
              Trang {page}/{pageCount}
            </span>
            <button className="btn ghost sm" disabled={page >= pageCount} onClick={() => setPage(page + 1)}>
              Cũ hơn →
            </button>
          </div>
        )}
      </div>
    </>
  );
}
