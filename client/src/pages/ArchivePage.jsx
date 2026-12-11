// SC12 Kho lưu trữ (Lãnh đạo, BR-07): nhiệm vụ đã kết thúc, chỉ đọc. Bấm vào một dòng để xem form giao
// và mọi phiên bản bài nộp ở màn chi tiết. Chat không còn: chỉ còn số tin và dấu vân tay chatDigest.
import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, apiErrorMessage } from '../api/client.js';
import { useSession } from '../session.jsx';
import { DataTable } from '../components/DataTable.jsx';
import { Stamp, Pill } from '../components/Badges.jsx';
import { formatDateTime, shorten } from '../labels.js';
import { decryptTitleSafely } from '../tasks/taskCrypto.js';

const STATUS_FILTERS = [
  ['', 'Tất cả'],
  ['COMPLETED', 'Hoàn thành'],
  ['CANCELLED', 'Đã hủy'],
];

export function ArchivePage() {
  const { user } = useSession();
  const navigate = useNavigate();
  const [statusFilter, setStatusFilter] = useState('');
  const [monthFilter, setMonthFilter] = useState(''); // YYYY-MM từ ô type="month"
  const [page, setPage] = useState(1);
  const [archiveData, setArchiveData] = useState({ items: [], total: 0, pageSize: 20 });
  const [errorMessage, setErrorMessage] = useState('');
  const [isLoading, setIsLoading] = useState(true);

  const loadArchive = useCallback(async () => {
    setIsLoading(true);
    setErrorMessage('');
    try {
      const { data } = await api.get('/archive', {
        params: { page, status: statusFilter || undefined, month: monthFilter || undefined },
      });
      const items = await Promise.all(
        data.items.map(async task => ({ ...task, title: await decryptTitleSafely(task, user.id) })),
      );
      setArchiveData({ ...data, items });
    } catch (error) {
      setErrorMessage(apiErrorMessage(error));
    } finally {
      setIsLoading(false);
    }
  }, [page, statusFilter, monthFilter, user.id]);

  useEffect(() => {
    loadArchive();
  }, [loadArchive]);

  const pageCount = Math.max(1, Math.ceil(archiveData.total / archiveData.pageSize));

  return (
    <>
      <div className="head">
        <div>
          <h1>Kho lưu trữ</h1>
          <div className="muted">Form giao và mọi phiên bản form nộp của nhiệm vụ đã kết thúc, chỉ đọc.</div>
        </div>
      </div>

      <div className="row" style={{ marginBottom: 12, alignItems: 'flex-end' }}>
        <div className="filters" role="group" aria-label="Lọc theo kết quả" style={{ margin: 0 }}>
          {STATUS_FILTERS.map(([statusKey, statusLabel]) => (
            <button
              key={statusKey || 'ALL'}
              aria-pressed={statusFilter === statusKey}
              onClick={() => {
                setStatusFilter(statusKey);
                setPage(1);
              }}
            >
              {statusLabel}
            </button>
          ))}
        </div>
        <div>
          <label className="f" htmlFor="archive-month" style={{ marginTop: 0 }}>
            Tháng kết thúc
          </label>
          <input
            id="archive-month"
            type="month"
            value={monthFilter}
            onChange={event => {
              setMonthFilter(event.target.value);
              setPage(1);
            }}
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
        caption="Nhiệm vụ đã kết thúc"
        rows={archiveData.items}
        onRowClick={task => navigate(`/nhiem-vu/${task.id}`)}
        emptyText={isLoading ? 'Đang tải…' : 'Kho trống ở bộ lọc này.'}
        columns={[
          {
            key: 'title',
            label: 'Nhiệm vụ',
            render: task => task.title ?? <span className="bad-t">Không giải mã được</span>,
          },
          { key: 'classification', label: 'Cấp mật', render: task => <Stamp level={task.classification} /> },
          { key: 'status', label: 'Kết quả', render: task => <Pill status={task.status} /> },
          { key: 'closedAt', label: 'Kết thúc', render: task => formatDateTime(task.closedAt) },
          { key: 'reworkCount', label: 'Làm lại', render: task => task.reworkCount || '—' },
          {
            key: 'chat',
            label: 'Chat đã xóa',
            render: task => (
              <>
                {task.chatCount ?? 0} tin
                <div className="small muted mono">{shorten(task.chatDigest, 10, 6)}</div>
              </>
            ),
          },
        ]}
      />

      {pageCount > 1 && (
        <div className="row" style={{ justifyContent: 'center', marginTop: 12 }}>
          <button className="btn ghost sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>
            ← Trang trước
          </button>
          <span className="small muted">
            Trang {page}/{pageCount}
          </span>
          <button className="btn ghost sm" disabled={page >= pageCount} onClick={() => setPage(page + 1)}>
            Trang sau →
          </button>
        </div>
      )}
    </>
  );
}
