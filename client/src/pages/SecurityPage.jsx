// SC15 Giám sát an ninh WebSocket và SC16 Điều khiển chế độ demo (Quản trị viên, M07-R11).
//
//   - Số kết nối, tin nhắn mỗi giây, RAM server: nhận qua WebSocket (security.stats, M09 phát mỗi giây).
//     Biểu đồ giữ 60 giây gần nhất.
//   - Cảnh báo realtime: tin security.alert (một bản ghi security_events) chèn lên đầu bảng.
//   - Lịch sử sự kiện, IP bị chặn, công tắc chế độ: API REST của M09.
// Chưa có M09 thì các API này trả 404: màn hình báo rõ "cần gói M09" thay vì báo lỗi khó hiểu.
import { useCallback, useEffect, useState } from 'react';
import { api, apiErrorMessage } from '../api/client.js';
import { useWsMessages, useWs } from '../ws/WsProvider.jsx';
import { useServerStatus } from '../serverStatus.jsx';
import { useToast } from '../components/Toast.jsx';
import { Modal } from '../components/Modal.jsx';
import { DataTable } from '../components/DataTable.jsx';
import { formatDateTime } from '../labels.js';
import { appendSample, buildSparklinePoints, SECURITY_EVENT_TYPES } from '../security/securityStats.js';

const MAX_LIVE_ALERTS = 30;

/** API M09 chưa có (404) thì trả null thay vì ném lỗi. */
async function getOptional(url, config) {
  try {
    return (await api.get(url, config)).data;
  } catch (error) {
    if (error.response?.status === 404) return null;
    throw error;
  }
}

function StatCard({ label, value, unit = '' }) {
  return (
    <div className="card stat">
      <span className="small muted">{label}</span>
      <b>{value === null ? '—' : `${Math.round(value).toLocaleString('vi-VN')}${unit}`}</b>
    </div>
  );
}

/** SC16: công tắc chế độ. Chỉ bật được khi server chạy DEMO_MODE=true (server kiểm lại). */
function SecurityModeSwitch({ modeInfo, onChanged }) {
  const showToast = useToast();
  const [pendingMode, setPendingMode] = useState(null);
  const [isBusy, setIsBusy] = useState(false);

  if (!modeInfo) return <p className="small muted">Công tắc chế độ cần gói M09.</p>;

  const confirmChange = async () => {
    setIsBusy(true);
    try {
      await api.put('/admin/security-mode', { mode: pendingMode });
      showToast(
        pendingMode === 'VULNERABLE'
          ? 'Đã chuyển sang chế độ dễ bị tấn công.'
          : 'Đã chuyển về chế độ an toàn.',
      );
      setPendingMode(null);
      onChanged();
    } catch (error) {
      showToast(apiErrorMessage(error), 'bad');
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <div>
      <div className="small muted" style={{ marginBottom: 4 }}>
        Chế độ server {modeInfo.demoEnabled ? '(DEMO_MODE=true)' : '(DEMO_MODE tắt: chỉ chạy An toàn)'}
      </div>
      <div className="seg" role="group" aria-label="Chế độ server">
        <button
          className="s"
          aria-pressed={modeInfo.mode === 'SECURE'}
          disabled={!modeInfo.demoEnabled || modeInfo.mode === 'SECURE'}
          onClick={() => setPendingMode('SECURE')}
        >
          An toàn
        </button>
        <button
          className="v"
          aria-pressed={modeInfo.mode === 'VULNERABLE'}
          disabled={!modeInfo.demoEnabled || modeInfo.mode === 'VULNERABLE'}
          onClick={() => setPendingMode('VULNERABLE')}
        >
          Dễ bị tấn công
        </button>
      </div>
      {pendingMode && (
        <Modal title="Đổi chế độ server" onClose={() => setPendingMode(null)}>
          <p>
            {pendingMode === 'VULNERABLE'
              ? 'Tắt các lớp phòng thủ WebSocket để trình diễn tấn công. Chỉ dùng trên máy demo.'
              : 'Bật lại toàn bộ lớp phòng thủ.'}
          </p>
          <div className={pendingMode === 'VULNERABLE' ? 'note bad' : 'note lock'}>
            Mọi người dùng sẽ thấy huy hiệu chế độ mới trên thanh trên. Việc đổi được ghi vào nhật ký truy
            cập.
          </div>
          <div className="acts">
            <button type="button" className="btn ghost" onClick={() => setPendingMode(null)}>
              Quay lại
            </button>
            <button
              type="button"
              className={pendingMode === 'VULNERABLE' ? 'btn danger' : 'btn ok'}
              onClick={confirmChange}
              disabled={isBusy}
            >
              Xác nhận
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

export function SecurityPage() {
  const { wsStatus } = useWs();
  const { refreshServerStatus } = useServerStatus();
  const showToast = useToast();
  const [latestStats, setLatestStats] = useState(null);
  const [messageRateSeries, setMessageRateSeries] = useState([]);
  const [liveAlerts, setLiveAlerts] = useState([]);
  const [eventHistory, setEventHistory] = useState(null);
  const [eventTypeFilter, setEventTypeFilter] = useState('');
  const [bans, setBans] = useState(null);
  const [modeInfo, setModeInfo] = useState(null);
  const [isM09Missing, setIsM09Missing] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');

  const loadRestData = useCallback(async () => {
    try {
      const [eventsData, bansData, modeData] = await Promise.all([
        getOptional('/admin/security-events', { params: { type: eventTypeFilter || undefined } }),
        getOptional('/admin/bans'),
        getOptional('/admin/security-mode'),
      ]);
      setEventHistory(eventsData);
      setBans(bansData);
      setModeInfo(modeData);
      setIsM09Missing(!eventsData && !bansData && !modeData);
      setErrorMessage('');
    } catch (error) {
      setErrorMessage(apiErrorMessage(error));
    }
  }, [eventTypeFilter]);

  useEffect(() => {
    loadRestData();
  }, [loadRestData]);

  useWsMessages(message => {
    if (message.type === 'security.stats') {
      setLatestStats(message);
      setMessageRateSeries(current => appendSample(current, message.msgPerSec));
    } else if (message.type === 'security.alert') {
      setLiveAlerts(current => [message, ...current].slice(0, MAX_LIVE_ALERTS));
    }
  });

  const unban = async ip => {
    try {
      await api.delete(`/admin/bans/${encodeURIComponent(ip)}`);
      showToast(`Đã gỡ chặn ${ip}.`);
      loadRestData();
    } catch (error) {
      showToast(apiErrorMessage(error), 'bad');
    }
  };

  const { points, peak } = buildSparklinePoints(messageRateSeries);
  const currentMode = modeInfo?.mode ?? 'SECURE';
  const alertRows = [...liveAlerts, ...(eventHistory?.items ?? [])];

  return (
    <>
      <div className="head">
        <div>
          <h1>Giám sát an ninh WebSocket</h1>
          <div className="muted">Số liệu thật từ server, cập nhật mỗi giây qua kênh security.stats.</div>
        </div>
        <SecurityModeSwitch
          modeInfo={modeInfo}
          onChanged={() => {
            loadRestData();
            refreshServerStatus();
          }}
        />
      </div>

      {isM09Missing && (
        <div className="note warn" style={{ marginBottom: 12 }}>
          Server chưa có gói M09 (lớp phòng thủ WebSocket): chưa có lịch sử sự kiện, danh sách IP bị chặn và
          công tắc chế độ. Số liệu realtime sẽ hiện khi M09 phát security.stats.
        </div>
      )}
      {errorMessage && (
        <div className="note bad" role="alert" style={{ marginBottom: 12 }}>
          {errorMessage}
        </div>
      )}

      <div className="stats">
        <StatCard label="Kết nối đang mở" value={latestStats?.connections ?? null} />
        <StatCard label="Tin nhắn mỗi giây" value={latestStats?.msgPerSec ?? null} />
        <StatCard label="RAM server (RSS)" value={latestStats?.rssMb ?? null} unit=" MB" />
      </div>

      <div className="card" style={{ marginBottom: 16 }}>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <h3 style={{ margin: 0 }}>Tin nhắn mỗi giây, 60 giây gần nhất</h3>
          <span className="small muted">
            {wsStatus === 'open' ? `đỉnh ${Math.round(peak)}` : 'đang kết nối WebSocket…'}
          </span>
        </div>
        <svg
          className="spark"
          viewBox="0 0 600 130"
          preserveAspectRatio="none"
          role="img"
          aria-label={`Biểu đồ tin nhắn mỗi giây, hiện tại ${Math.round(latestStats?.msgPerSec ?? 0)}`}
        >
          <line x1="0" y1="125" x2="600" y2="125" stroke="var(--line)" />
          {points && (
            <polyline
              points={points}
              fill="none"
              stroke={currentMode === 'SECURE' ? '#1d7048' : '#c8371e'}
              strokeWidth="2"
              vectorEffect="non-scaling-stroke"
            />
          )}
        </svg>
      </div>

      <h2>Kịch bản tấn công</h2>
      <p className="muted small">
        Chạy bằng lệnh <span className="mono">npm run attack -- A1</span> (gói M10). Cảnh báo hiện ngay ở bảng
        dưới và trên biểu đồ.
      </p>

      <div className="row" style={{ justifyContent: 'space-between', marginTop: 18 }}>
        <h2 style={{ margin: 0 }}>Cảnh báo</h2>
        <select
          aria-label="Lọc loại sự kiện"
          value={eventTypeFilter}
          onChange={event => setEventTypeFilter(event.target.value)}
          style={{ width: 'auto' }}
        >
          <option value="">Mọi loại</option>
          {SECURITY_EVENT_TYPES.map(eventType => (
            <option key={eventType} value={eventType}>
              {eventType}
            </option>
          ))}
        </select>
      </div>
      <DataTable
        caption="Cảnh báo an ninh"
        rows={alertRows.filter(alert => !eventTypeFilter || alert.type === eventTypeFilter)}
        rowKey={alert => String(alert.id)}
        emptyText="Chưa có cảnh báo."
        columns={[
          {
            key: 'createdAt',
            label: 'Thời gian',
            render: alert => <span style={{ whiteSpace: 'nowrap' }}>{formatDateTime(alert.createdAt)}</span>,
          },
          { key: 'type', label: 'Sự kiện', className: 'mono' },
          {
            key: 'severity',
            label: 'Mức',
            render: alert => (
              <span className={alert.severity === 'HIGH' ? 'bad-t' : undefined}>{alert.severity}</span>
            ),
          },
          {
            key: 'mode',
            label: 'Chế độ',
            render: alert => (alert.mode === 'VULNERABLE' ? 'Dễ bị tấn công' : 'An toàn'),
          },
          {
            key: 'ip',
            label: 'IP / người',
            render: alert => (
              <>
                <span className="mono">{alert.ip ?? '—'}</span>
                {(alert.username ?? alert.userId) && (
                  <div className="small muted">{alert.username ?? alert.userId}</div>
                )}
              </>
            ),
          },
          { key: 'action', label: 'Phản ứng', render: alert => alert.action ?? '—' },
        ]}
      />

      <h2 style={{ marginTop: 18 }}>IP đang bị chặn</h2>
      {!bans ? (
        <p className="muted">Cần gói M09.</p>
      ) : bans.items.length === 0 ? (
        <p className="muted">Không có IP nào bị chặn.</p>
      ) : (
        <DataTable
          caption="IP đang bị chặn"
          rows={bans.items}
          rowKey={ban => ban.ip}
          columns={[
            { key: 'ip', label: 'IP', className: 'mono' },
            { key: 'reason', label: 'Lý do', render: ban => ban.reason ?? '—' },
            { key: 'until', label: 'Chặn tới', render: ban => formatDateTime(ban.until) },
            {
              key: 'actions',
              label: 'Thao tác',
              render: ban => (
                <button className="btn ghost sm" onClick={() => unban(ban.ip)}>
                  Gỡ chặn
                </button>
              ),
            },
          ]}
        />
      )}
      <div className="note" style={{ marginTop: 12 }}>
        Mỗi IP có điểm nghi ngờ, giảm 1 điểm mỗi 10 giây. Từ 20 điểm trở lên thì chặn IP 10 phút và đóng mọi
        kết nối của IP đó.
      </div>
    </>
  );
}
