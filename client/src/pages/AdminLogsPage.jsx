// SC14 Nhật ký truy cập (Quản trị viên, M02-R09): chỉ đọc. Server không có API sửa hay xóa nhật ký;
// MySQL tự xóa bản ghi quá 90 ngày. Giao diện 2.0 theo bản mẫu sc_14.
import { useCallback, useEffect, useState } from 'react';
import { api, apiErrorMessage } from '../api/client.js';
import { DataTable } from '../components/DataTable.jsx';
import { Icon } from '../components/Icon.jsx';
import { Notice } from '../components/Notice.jsx';
import { PageHeader } from '../components/PageHeader.jsx';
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

  /** Sự kiện xấu (sai mật khẩu, khóa tài khoản) tô đỏ để Quản trị viên nhìn ra ngay. */
  const isBadEvent = eventCode => /FAIL|LOCK/.test(eventCode);

  return (
    <div className="flex flex-col gap-xl">
      <PageHeader
        eyebrow="Quản trị hệ thống"
        title="Nhật ký truy cập"
        subtitle="Chỉ đọc: không ai sửa hay xóa được. Bản ghi quá 90 ngày tự xóa."
      />

      {errorMessage && <Notice tone="bad">{errorMessage}</Notice>}

      <DataTable
        caption="Nhật ký truy cập"
        rows={logData.items}
        emptyText={isLoading ? 'Đang tải…' : 'Không có bản ghi.'}
        toolbar={
          <div className="flex w-full flex-wrap items-end gap-md">
            <div className="flex flex-col gap-xs">
              <label className="font-label text-label-md text-on-surface-secondary" htmlFor="log-event">
                Sự kiện
              </label>
              <select
                id="log-event"
                className="select-field h-9 w-auto"
                value={filters.event}
                onChange={event => setFilter('event', event.target.value)}
              >
                <option value="">Mọi sự kiện</option>
                {Object.entries(ACCESS_EVENT_LABEL).map(([eventKey, eventLabel]) => (
                  <option key={eventKey} value={eventKey}>
                    {eventLabel}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-xs">
              <label className="font-label text-label-md text-on-surface-secondary" htmlFor="log-from">
                Từ ngày
              </label>
              <input
                id="log-from"
                type="date"
                className="input-field h-9 w-auto px-md"
                value={filters.fromDate}
                onChange={event => setFilter('fromDate', event.target.value)}
              />
            </div>
            <div className="flex flex-col gap-xs">
              <label className="font-label text-label-md text-on-surface-secondary" htmlFor="log-to">
                Đến ngày
              </label>
              <input
                id="log-to"
                type="date"
                className="input-field h-9 w-auto px-md"
                value={filters.toDate}
                onChange={event => setFilter('toDate', event.target.value)}
              />
            </div>
          </div>
        }
        footer={
          <>
            <span className="font-label text-label-md text-on-surface-secondary">
              {logData.total} bản ghi, {logData.pageSize} mỗi trang.
            </span>
            {pageCount > 1 && (
              <div className="flex items-center gap-sm">
                <button
                  className="btn-secondary btn-sm"
                  disabled={page <= 1}
                  onClick={() => setPage(page - 1)}
                >
                  <Icon name="chevron_left" className="text-body-md" />
                  Mới hơn
                </button>
                <span className="font-label text-label-md text-on-surface-secondary">
                  Trang {page}/{pageCount}
                </span>
                <button
                  className="btn-secondary btn-sm"
                  disabled={page >= pageCount}
                  onClick={() => setPage(page + 1)}
                >
                  Cũ hơn
                  <Icon name="chevron_right" className="text-body-md" />
                </button>
              </div>
            )}
          </>
        }
        columns={[
          {
            key: 'createdAt',
            label: 'Thời gian',
            className: 'whitespace-nowrap tabular-nums',
            render: logEntry => formatDateTime(logEntry.createdAt),
          },
          {
            key: 'username',
            label: 'Người dùng',
            render: logEntry => <span className="font-title text-title-sm">{logEntry.username ?? '—'}</span>,
          },
          {
            key: 'event',
            label: 'Sự kiện',
            render: logEntry => (
              <span
                className={`inline-flex items-center gap-xs whitespace-nowrap rounded-full border px-sm py-xs font-label text-label-sm ${
                  isBadEvent(logEntry.event)
                    ? 'border-crimson-border bg-crimson-surface text-crimson-dark'
                    : 'border-outline bg-surface-subtle text-on-surface-secondary'
                }`}
              >
                {ACCESS_EVENT_LABEL[logEntry.event] ?? logEntry.event}
              </span>
            ),
          },
          {
            key: 'target',
            label: 'Đối tượng',
            className: 'break-all font-mono text-mono-sm text-on-surface-secondary',
            render: logEntry => logEntry.target ?? '—',
          },
          { key: 'ip', label: 'IP', className: 'whitespace-nowrap font-mono text-mono-sm' },
        ]}
      />
    </div>
  );
}
