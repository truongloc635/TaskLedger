// SC12 Kho lưu trữ (Lãnh đạo, BR-07): nhiệm vụ đã kết thúc, chỉ đọc. Bấm vào một dòng để xem form giao
// và mọi phiên bản bài nộp ở màn chi tiết. Chat không còn: chỉ còn số tin và dấu vân tay chatDigest.
// Giao diện 2.0 theo bản mẫu sc_12.
import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, apiErrorMessage } from '../api/client.js';
import { useSession } from '../session.jsx';
import { DataTable } from '../components/DataTable.jsx';
import { Stamp, Pill } from '../components/Badges.jsx';
import { Notice } from '../components/Notice.jsx';
import { FilterTabs, Pagination } from '../components/ListControls.jsx';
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
    <div className="flex flex-col gap-xl">
      <section className="flex flex-col gap-xs">
        <p className="font-label text-label-md uppercase tracking-wider text-emerald-dark">
          Quản lý nhiệm vụ
        </p>
        <h1 className="page-title">Kho lưu trữ</h1>
        <p className="page-subtitle">
          Form giao và mọi phiên bản form nộp của nhiệm vụ đã kết thúc, chỉ đọc.
        </p>
      </section>

      {errorMessage && <Notice tone="bad">{errorMessage}</Notice>}

      <DataTable
        caption="Nhiệm vụ đã kết thúc"
        rows={archiveData.items}
        onRowClick={task => navigate(`/nhiem-vu/${task.id}`)}
        emptyText={isLoading ? 'Đang tải…' : 'Kho trống ở bộ lọc này.'}
        toolbar={
          <>
            <FilterTabs
              ariaLabel="Lọc theo kết quả"
              filters={STATUS_FILTERS.map(([statusKey, statusLabel]) => ({
                key: statusKey,
                label: statusLabel,
              }))}
              activeKey={statusFilter}
              onChange={key => {
                setStatusFilter(key);
                setPage(1);
              }}
            />
            <div className="flex items-center gap-sm">
              <label className="font-label text-label-md text-on-surface-secondary" htmlFor="archive-month">
                Tháng kết thúc
              </label>
              <input
                id="archive-month"
                type="month"
                className="h-9 rounded-sm border border-outline bg-surface-canvas px-md font-label text-label-md text-on-surface focus:border-primary focus:ring-0"
                value={monthFilter}
                onChange={event => {
                  setMonthFilter(event.target.value);
                  setPage(1);
                }}
              />
            </div>
          </>
        }
        footer={
          pageCount > 1 ? (
            <Pagination
              page={page}
              pageCount={pageCount}
              total={archiveData.total}
              unit="nhiệm vụ"
              onChange={setPage}
            />
          ) : null
        }
        columns={[
          {
            key: 'title',
            label: 'Nhiệm vụ',
            render: task => (
              <span className="font-title text-title-sm">
                {task.title ?? <span className="text-crimson-dark">Không giải mã được</span>}
              </span>
            ),
          },
          { key: 'classification', label: 'Cấp mật', render: task => <Stamp level={task.classification} /> },
          { key: 'status', label: 'Kết quả', render: task => <Pill status={task.status} /> },
          {
            key: 'closedAt',
            label: 'Kết thúc',
            className: 'whitespace-nowrap tabular-nums',
            render: task => formatDateTime(task.closedAt),
          },
          { key: 'reworkCount', label: 'Làm lại', render: task => task.reworkCount || '—' },
          {
            key: 'chat',
            label: 'Chat đã xóa',
            render: task => (
              <div className="flex flex-col gap-xs">
                <span>{task.chatCount ?? 0} tin</span>
                <span className="w-fit rounded-sm bg-surface-subtle px-sm py-xs font-mono text-mono-sm text-on-surface-secondary">
                  {shorten(task.chatDigest, 10, 6)}
                </span>
              </div>
            ),
          },
        ]}
      />
    </div>
  );
}
