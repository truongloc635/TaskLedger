// SC06 Danh sách nhiệm vụ (Lãnh đạo: nhiệm vụ mình giao; Nhân viên: nhiệm vụ mình được giao).
// Giao diện 2.0 theo bản mẫu sc_06: dải thông báo, 4 thẻ số liệu, bảng có bộ lọc trạng thái dạng tab.
//
// Server trả tiêu đề ĐÃ MÃ HÓA kèm bản bọc khóa của chính người xem; trình duyệt mở khóa nhiệm vụ
// rồi giải tiêu đề. Danh sách tự tải lại khi có task.updated hay notify qua WebSocket.
import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, apiErrorMessage } from '../api/client.js';
import { useSession } from '../session.jsx';
import { useWsMessages } from '../ws/WsProvider.jsx';
import { DataTable } from '../components/DataTable.jsx';
import { Stamp, Pill, Flag } from '../components/Badges.jsx';
import { Icon } from '../components/Icon.jsx';
import { Notice } from '../components/Notice.jsx';
import { FilterTabs, Pagination } from '../components/ListControls.jsx';
import {
  CLEARANCE_LABEL,
  deadlineToMs,
  formatDateTime,
  formatDeadline,
  isClosedStatus,
  isOverdue,
} from '../labels.js';
import { decryptTitleSafely } from '../tasks/taskCrypto.js';

// Bộ lọc gửi lên server (status) hoặc lọc tại chỗ (có phản hồi, quá hạn: server không có cột này).
const FILTERS = [
  { key: 'ALL', label: 'Tất cả' },
  { key: 'ASSIGNED', label: 'Đã giao', status: 'ASSIGNED' },
  { key: 'IN_PROGRESS', label: 'Đang thực hiện', status: 'IN_PROGRESS' },
  { key: 'SUBMITTED', label: 'Đã nộp', status: 'SUBMITTED' },
  { key: 'FEEDBACK', label: 'Có phản hồi', leaderOnly: true, matches: task => task.hasFeedback },
  { key: 'OVERDUE', label: 'Quá hạn', matches: task => isOverdue(task) },
];

/** Giải tiêu đề cho cả trang (song song); lỗi giải mã thì hiện câu báo cho dòng đó. */
async function decryptPage(items, myUserId) {
  return Promise.all(items.map(async task => ({ ...task, title: await decryptTitleSafely(task, myUserId) })));
}

export function TaskListPage() {
  const { user } = useSession();
  const navigate = useNavigate();
  const isLeader = user.role === 'LEADER';
  const [filterKey, setFilterKey] = useState('ALL');
  const [page, setPage] = useState(1);
  const [listData, setListData] = useState({ items: [], total: 0, pageSize: 20 });
  const [errorMessage, setErrorMessage] = useState('');
  const [isLoading, setIsLoading] = useState(true);

  const activeFilter = FILTERS.find(filter => filter.key === filterKey);

  const loadTasks = useCallback(async () => {
    setErrorMessage('');
    try {
      const { data } = await api.get('/tasks', { params: { page, status: activeFilter.status } });
      setListData({ ...data, items: await decryptPage(data.items, user.id) });
    } catch (error) {
      setErrorMessage(apiErrorMessage(error));
    } finally {
      setIsLoading(false);
    }
  }, [page, activeFilter, user.id]);

  useEffect(() => {
    loadTasks();
  }, [loadTasks]);

  // Có thay đổi trên nhiệm vụ (đổi trạng thái, được giao mới...): tải lại cho đúng trạng thái.
  useWsMessages(message => {
    if (message.type === 'task.updated' || message.type === 'notify') loadTasks();
  });

  const openTasks = listData.items.filter(task => !isClosedStatus(task.status));
  const closedTasks = listData.items.filter(task => isClosedStatus(task.status));
  const visibleRows = (activeFilter.matches ? openTasks.filter(activeFilter.matches) : openTasks).sort(
    (first, second) => deadlineToMs(first.deadline) - deadlineToMs(second.deadline),
  );
  const pageCount = Math.max(1, Math.ceil(listData.total / listData.pageSize));

  // Bốn thẻ số liệu như bản mẫu, đếm từ nhiệm vụ ĐANG TẢI (không gọi thêm API). Bản mẫu có "Hoàn thành
  // đúng hạn 94,2%" nhưng server chưa có API thống kê, nên thay bằng số liệu tính được thật (GĐ4 mới
  // làm trang Tổng quan có thống kê đầy đủ).
  const kpiCards = [
    {
      label: 'Nhiệm vụ đang mở',
      value: openTasks.length,
      icon: 'assignment',
      tone: 'bg-sky-surface text-sky',
    },
    {
      label: isLeader ? 'Chờ phê duyệt' : 'Đã nộp, chờ duyệt',
      value: openTasks.filter(task => task.status === 'SUBMITTED').length,
      icon: 'fact_check',
      tone: 'bg-violet-surface text-violet',
    },
    {
      label: 'Đang thực hiện',
      value: openTasks.filter(task => task.status === 'IN_PROGRESS').length,
      icon: 'pending_actions',
      tone: 'bg-amber-surface text-amber-dark',
    },
    {
      label: 'Cảnh báo quá hạn',
      value: openTasks.filter(task => isOverdue(task)).length,
      icon: 'schedule_send',
      tone: 'bg-crimson-surface text-crimson',
      danger: true,
    },
  ];

  const columns = [
    {
      key: 'title',
      label: 'Nhiệm vụ',
      render: task => (
        <a
          href={`/nhiem-vu/${task.id}`}
          className="font-title text-title-sm text-on-surface hover:text-primary hover:underline"
          onClick={event => {
            event.preventDefault();
            event.stopPropagation();
            navigate(`/nhiem-vu/${task.id}`);
          }}
        >
          {task.title ?? <span className="text-crimson-dark">Không giải mã được</span>}
        </a>
      ),
    },
    { key: 'classification', label: 'Cấp mật', render: task => <Stamp level={task.classification} /> },
    { key: 'status', label: 'Trạng thái', render: task => <Pill status={task.status} /> },
    {
      key: 'deadline',
      label: 'Hạn chót',
      className: 'tabular-nums',
      render: task => (
        <div className="flex flex-col items-start gap-xs whitespace-nowrap">
          {formatDeadline(task.deadline)}
          {isOverdue(task) && <Flag icon="warning">Quá hạn</Flag>}
        </div>
      ),
    },
    {
      key: 'notes',
      label: 'Ghi chú',
      render: task => (
        <div className="flex flex-wrap gap-xs">
          {isLeader && task.hasFeedback && (
            <Flag tone="amber" icon="chat">
              Có phản hồi
            </Flag>
          )}
          {task.reworkCount > 0 && (
            <Flag tone="neutral" icon="replay">
              Làm lại ×{task.reworkCount}
            </Flag>
          )}
        </div>
      ),
    },
  ];

  const filterTabs = (
    <FilterTabs
      ariaLabel="Lọc theo trạng thái"
      filters={FILTERS.filter(filter => isLeader || !filter.leaderOnly)}
      activeKey={filterKey}
      onChange={key => {
        setFilterKey(key);
        setPage(1);
      }}
    />
  );
  const pagination = (
    <Pagination page={page} pageCount={pageCount} total={listData.total} unit="nhiệm vụ" onChange={setPage} />
  );

  return (
    <div className="flex flex-col gap-xl">
      <Notice tone="warn" icon="vpn_key">
        Tiêu đề và nội dung nhiệm vụ được mã hóa trên trình duyệt; server chỉ giữ bản mã. Danh sách tự cập
        nhật khi có thay đổi.
      </Notice>

      <section className="flex flex-wrap items-end justify-between gap-lg">
        <div className="flex flex-col gap-xs">
          <h1 className="page-title">Nhiệm vụ</h1>
          <p className="page-subtitle">
            {isLeader
              ? 'Chỉ hiện nhiệm vụ do bạn tạo. Nhiệm vụ đã kết thúc nằm trong Kho lưu trữ.'
              : `Chỉ hiện nhiệm vụ bạn được giao và đủ cấp mật (${CLEARANCE_LABEL[user.clearance]}).`}
          </p>
        </div>
        {isLeader && (
          <button className="btn-primary" onClick={() => navigate('/nhiem-vu/moi')}>
            <Icon name="add" className="text-headline-md" />
            Giao nhiệm vụ
          </button>
        )}
      </section>

      <section
        className="grid grid-cols-1 items-stretch gap-lg sm:grid-cols-2 xl:grid-cols-4"
        aria-label="Chỉ số nhiệm vụ"
      >
        {kpiCards.map(card => (
          <article key={card.label} className="panel-card flex h-full flex-col justify-between gap-md p-lg">
            <header className="flex items-center justify-between gap-sm">
              <h2 className="font-title text-title-sm text-on-surface-secondary">{card.label}</h2>
              <span
                className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-sm ${card.tone}`}
              >
                <Icon name={card.icon} className="text-headline-md" />
              </span>
            </header>
            <p
              className={`font-kpi text-kpi-lg tabular-nums ${card.danger && card.value > 0 ? 'text-crimson' : 'text-on-surface'}`}
            >
              {card.value}
            </p>
          </article>
        ))}
      </section>

      {errorMessage && <Notice tone="bad">{errorMessage}</Notice>}

      <DataTable
        caption="Danh sách nhiệm vụ"
        columns={columns}
        rows={visibleRows}
        onRowClick={task => navigate(`/nhiem-vu/${task.id}`)}
        emptyText={isLoading ? 'Đang tải…' : 'Không có nhiệm vụ nào ở bộ lọc này.'}
        toolbar={filterTabs}
        footer={pageCount > 1 ? pagination : null}
      />

      {!isLeader && closedTasks.length > 0 && (
        <section className="flex flex-col gap-md">
          <div className="flex flex-col gap-xs">
            <h2 className="section-title">Đã kết thúc</h2>
            <p className="field-hint">
              Nội dung đã chuyển vào kho của Lãnh đạo. Bạn chỉ còn thấy tiêu đề, trạng thái và ngày kết thúc.
            </p>
          </div>
          <DataTable
            caption="Nhiệm vụ đã kết thúc"
            columns={[
              { key: 'title', label: 'Nhiệm vụ', render: task => task.title ?? 'Không giải mã được' },
              { key: 'status', label: 'Trạng thái', render: task => <Pill status={task.status} /> },
              { key: 'closedAt', label: 'Kết thúc', render: task => formatDateTime(task.closedAt) },
            ]}
            rows={closedTasks}
          />
        </section>
      )}
    </div>
  );
}
