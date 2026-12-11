// SC06 Danh sách nhiệm vụ (Lãnh đạo: nhiệm vụ mình giao; Nhân viên: nhiệm vụ mình được giao).
//
// Server trả tiêu đề ĐÃ MÃ HÓA kèm bản bọc khóa của chính người xem; trình duyệt mở khóa nhiệm vụ
// rồi giải tiêu đề. Danh sách tự tải lại khi có task.updated hay notify qua WebSocket.
import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, apiErrorMessage } from '../api/client.js';
import { useSession } from '../session.jsx';
import { useWsMessages } from '../ws/WsProvider.jsx';
import { DataTable } from '../components/DataTable.jsx';
import { Stamp, Pill } from '../components/Badges.jsx';
import { CLEARANCE_LABEL, formatDateTime, formatDeadline, isClosedStatus, isOverdue } from '../labels.js';
import { decryptTitleSafely } from '../tasks/taskCrypto.js';

// Bộ lọc gửi lên server (status) hoặc lọc tại chỗ (có phản hồi, quá hạn: server không có cột này).
const FILTERS = [
  { key: 'ALL', label: 'Tất cả' },
  { key: 'ASSIGNED', label: 'Đã giao', status: 'ASSIGNED' },
  { key: 'IN_PROGRESS', label: 'Đang thực hiện', status: 'IN_PROGRESS' },
  { key: 'SUBMITTED', label: 'Đã nộp', status: 'SUBMITTED' },
  { key: 'PENDING_CHAIN', label: 'Chờ blockchain', status: 'PENDING_CHAIN', leaderOnly: true },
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

  // Có thay đổi trên nhiệm vụ (chain xác nhận, được giao mới...): tải lại cho đúng trạng thái.
  useWsMessages(message => {
    if (message.type === 'task.updated' || message.type === 'notify') loadTasks();
  });

  const openTasks = listData.items.filter(task => !isClosedStatus(task.status));
  const closedTasks = listData.items.filter(task => isClosedStatus(task.status));
  const visibleRows = (activeFilter.matches ? openTasks.filter(activeFilter.matches) : openTasks).sort(
    (first, second) => first.deadline - second.deadline,
  );
  const pageCount = Math.max(1, Math.ceil(listData.total / listData.pageSize));

  const columns = [
    {
      key: 'title',
      label: 'Nhiệm vụ',
      render: task => (
        <>
          <a
            href={`/nhiem-vu/${task.id}`}
            onClick={event => {
              event.preventDefault();
              event.stopPropagation();
              navigate(`/nhiem-vu/${task.id}`);
            }}
          >
            {task.title ?? <span className="bad-t">Không giải mã được</span>}
          </a>
        </>
      ),
    },
    { key: 'classification', label: 'Cấp mật', render: task => <Stamp level={task.classification} /> },
    { key: 'status', label: 'Trạng thái', render: task => <Pill status={task.status} /> },
    {
      key: 'deadline',
      label: 'Hạn chót',
      render: task => (
        <span style={{ whiteSpace: 'nowrap' }}>
          {formatDeadline(task.deadline)}
          {isOverdue(task) && (
            <div>
              <span className="flag">Quá hạn</span>
            </div>
          )}
        </span>
      ),
    },
    {
      key: 'notes',
      label: 'Ghi chú',
      render: task => (
        <>
          {isLeader && task.hasFeedback && <span className="flag">Có phản hồi</span>}
          {task.reworkCount > 0 && <span className="flag n">Làm lại ×{task.reworkCount}</span>}
        </>
      ),
    },
  ];

  return (
    <>
      <div className="head">
        <div>
          <h1>Nhiệm vụ</h1>
          <div className="muted">
            {isLeader
              ? 'Chỉ hiện nhiệm vụ do bạn tạo. Nhiệm vụ đã kết thúc nằm trong Kho lưu trữ.'
              : `Chỉ hiện nhiệm vụ bạn được giao và đủ cấp mật (${CLEARANCE_LABEL[user.clearance]}).`}
          </div>
        </div>
        {isLeader && (
          <button className="btn danger" onClick={() => navigate('/nhiem-vu/moi')} disabled={!user.wallet}>
            Giao nhiệm vụ
          </button>
        )}
      </div>

      {!user.wallet && (
        <div className="note warn" style={{ marginBottom: 12 }}>
          Bạn chưa liên kết ví MetaMask nên chưa thao tác được nhiệm vụ. Vào Hồ sơ để liên kết.
        </div>
      )}

      <div className="filters" role="group" aria-label="Lọc theo trạng thái">
        {FILTERS.filter(filter => isLeader || !filter.leaderOnly).map(filter => (
          <button
            key={filter.key}
            aria-pressed={filterKey === filter.key}
            onClick={() => {
              setFilterKey(filter.key);
              setPage(1);
            }}
          >
            {filter.label}
          </button>
        ))}
      </div>

      {errorMessage && (
        <div className="note bad" role="alert" style={{ marginBottom: 12 }}>
          {errorMessage}
        </div>
      )}

      <DataTable
        caption="Danh sách nhiệm vụ"
        columns={columns}
        rows={visibleRows}
        onRowClick={task => navigate(`/nhiem-vu/${task.id}`)}
        emptyText={isLoading ? 'Đang tải…' : 'Không có nhiệm vụ nào ở bộ lọc này.'}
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

      {!isLeader && closedTasks.length > 0 && (
        <>
          <h2 style={{ marginTop: 28 }}>Đã kết thúc</h2>
          <p className="muted small">
            Nội dung đã chuyển vào kho của Lãnh đạo. Bạn chỉ còn thấy tiêu đề, trạng thái và ngày kết thúc.
          </p>
          <DataTable
            caption="Nhiệm vụ đã kết thúc"
            columns={[
              { key: 'title', label: 'Nhiệm vụ', render: task => task.title ?? 'Không giải mã được' },
              { key: 'status', label: 'Trạng thái', render: task => <Pill status={task.status} /> },
              { key: 'closedAt', label: 'Kết thúc', render: task => formatDateTime(task.closedAt) },
            ]}
            rows={closedTasks}
          />
        </>
      )}
    </>
  );
}
