// SC15 Giám sát an ninh WebSocket và SC16 Điều khiển chế độ demo (Quản trị viên, M07-R11).
// Giao diện 2.0 theo bản mẫu sc_15_16.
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
import { Modal, ModalActions } from '../components/Modal.jsx';
import { DataTable } from '../components/DataTable.jsx';
import { Flag } from '../components/Badges.jsx';
import { Icon } from '../components/Icon.jsx';
import { Notice } from '../components/Notice.jsx';
import { PageHeader } from '../components/PageHeader.jsx';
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

function StatCard({ label, value, unit = '', icon, tone }) {
  return (
    <article className="panel-card flex flex-col justify-between gap-md p-lg">
      <header className="flex items-center justify-between gap-sm">
        <h3 className="font-title text-title-sm text-on-surface-secondary">{label}</h3>
        <span className={`inline-flex h-9 w-9 items-center justify-center rounded-sm ${tone}`}>
          <Icon name={icon} className="text-headline-md" />
        </span>
      </header>
      <p className="font-kpi text-kpi-lg tabular-nums text-on-surface">
        {value === null ? '—' : `${Math.round(value).toLocaleString('vi-VN')}${unit}`}
      </p>
    </article>
  );
}

/** SC16: công tắc chế độ. Chỉ bật được khi server chạy DEMO_MODE=true (server kiểm lại). */
function SecurityModeSwitch({ modeInfo, onChanged }) {
  const showToast = useToast();
  const [pendingMode, setPendingMode] = useState(null);
  const [isBusy, setIsBusy] = useState(false);

  if (!modeInfo) return <p className="field-hint">Công tắc chế độ cần gói M09.</p>;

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
    <div className="flex flex-col items-start gap-xs">
      <span className="font-label text-label-md text-on-surface-secondary">
        Chế độ server {modeInfo.demoEnabled ? '(DEMO_MODE=true)' : '(DEMO_MODE tắt: chỉ chạy An toàn)'}
      </span>
      {/* Hai nút liền nhau như công tắc; nút của chế độ đang chạy tô màu và không bấm được. */}
      <div
        className="inline-flex rounded border border-outline-strong bg-surface p-xs"
        role="group"
        aria-label="Chế độ server"
      >
        <button
          type="button"
          aria-pressed={modeInfo.mode === 'SECURE'}
          disabled={!modeInfo.demoEnabled || modeInfo.mode === 'SECURE'}
          onClick={() => setPendingMode('SECURE')}
          className={`inline-flex items-center gap-xs rounded-sm px-md py-xs font-label text-label-md ${
            modeInfo.mode === 'SECURE'
              ? 'bg-emerald-dark text-on-primary'
              : 'text-on-surface-secondary hover:bg-surface-subtle disabled:opacity-60'
          }`}
        >
          <Icon name="shield" className="text-body-md" />
          An toàn
        </button>
        <button
          type="button"
          aria-pressed={modeInfo.mode === 'VULNERABLE'}
          disabled={!modeInfo.demoEnabled || modeInfo.mode === 'VULNERABLE'}
          onClick={() => setPendingMode('VULNERABLE')}
          className={`inline-flex items-center gap-xs rounded-sm px-md py-xs font-label text-label-md ${
            modeInfo.mode === 'VULNERABLE'
              ? 'bg-crimson text-on-primary'
              : 'text-on-surface-secondary hover:bg-surface-subtle disabled:opacity-60'
          }`}
        >
          <Icon name="bug_report" className="text-body-md" />
          Dễ bị tấn công
        </button>
      </div>
      {pendingMode && (
        <Modal
          title="Đổi chế độ server"
          onClose={() => setPendingMode(null)}
          icon={pendingMode === 'VULNERABLE' ? 'bug_report' : 'shield'}
          iconTone={pendingMode === 'VULNERABLE' ? 'crimson' : 'emerald'}
        >
          <p className="font-body text-body-md text-on-surface">
            {pendingMode === 'VULNERABLE'
              ? 'Tắt các lớp phòng thủ WebSocket để trình diễn tấn công. Chỉ dùng trên máy demo.'
              : 'Bật lại toàn bộ lớp phòng thủ.'}
          </p>
          <Notice tone={pendingMode === 'VULNERABLE' ? 'bad' : 'lock'}>
            Mọi người dùng sẽ thấy huy hiệu chế độ mới trên thanh trên. Việc đổi được ghi vào nhật ký truy
            cập.
          </Notice>
          <ModalActions>
            <button type="button" className="btn-secondary btn-sm" onClick={() => setPendingMode(null)}>
              Quay lại
            </button>
            <button
              type="button"
              className={`${pendingMode === 'VULNERABLE' ? 'btn-danger' : 'btn-success'} btn-sm`}
              onClick={confirmChange}
              disabled={isBusy}
            >
              Xác nhận
            </button>
          </ModalActions>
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
    <div className="flex flex-col gap-xl">
      <PageHeader
        eyebrow="Quản trị hệ thống"
        title="Giám sát an ninh WebSocket"
        subtitle="Số liệu thật từ server, cập nhật mỗi giây qua kênh security.stats."
        actions={
          <SecurityModeSwitch
            modeInfo={modeInfo}
            onChanged={() => {
              loadRestData();
              refreshServerStatus();
            }}
          />
        }
      />

      {isM09Missing && (
        <Notice tone="warn">
          Server chưa có gói M09 (lớp phòng thủ WebSocket): chưa có lịch sử sự kiện, danh sách IP bị chặn và
          công tắc chế độ. Số liệu realtime sẽ hiện khi M09 phát security.stats.
        </Notice>
      )}
      {errorMessage && <Notice tone="bad">{errorMessage}</Notice>}

      <section className="grid grid-cols-1 gap-lg sm:grid-cols-3" aria-label="Số liệu realtime">
        <StatCard
          label="Kết nối đang mở"
          value={latestStats?.connections ?? null}
          icon="lan"
          tone="bg-sky-surface text-sky"
        />
        <StatCard
          label="Tin nhắn mỗi giây"
          value={latestStats?.msgPerSec ?? null}
          icon="speed"
          tone="bg-violet-surface text-violet"
        />
        <StatCard
          label="RAM server (RSS)"
          value={latestStats?.rssMb ?? null}
          unit=" MB"
          icon="memory"
          tone="bg-amber-surface text-amber-dark"
        />
      </section>

      <section className="panel-card flex flex-col gap-md p-lg">
        <div className="flex flex-wrap items-center justify-between gap-sm">
          <h2 className="font-title text-title-sm text-on-surface">Lưu lượng tin nhắn (60 giây gần nhất)</h2>
          <span className="font-label text-label-md tabular-nums text-on-surface-secondary">
            {wsStatus === 'open' ? `đỉnh ${Math.round(peak)} tin/giây` : 'đang kết nối WebSocket…'}
          </span>
        </div>
        <svg
          className="h-32 w-full"
          viewBox="0 0 600 130"
          preserveAspectRatio="none"
          role="img"
          aria-label={`Biểu đồ tin nhắn mỗi giây, hiện tại ${Math.round(latestStats?.msgPerSec ?? 0)}`}
        >
          <line x1="0" y1="125" x2="600" y2="125" className="stroke-outline" />
          {points && (
            <polyline
              points={points}
              fill="none"
              // Xanh khi chế độ an toàn, đỏ khi đang ở chế độ dễ bị tấn công: nhìn biểu đồ là biết chế độ.
              className={currentMode === 'SECURE' ? 'stroke-emerald' : 'stroke-crimson'}
              strokeWidth="2"
              vectorEffect="non-scaling-stroke"
            />
          )}
        </svg>
        <p className="field-hint">
          Kịch bản tấn công chạy bằng lệnh{' '}
          <code className="font-mono text-mono-sm">npm run attack -- A1</code> (gói M10). Cảnh báo hiện ngay ở
          bảng dưới và trên biểu đồ.
        </p>
      </section>

      <section className="flex flex-col gap-md">
        <h2 className="section-title">Cảnh báo an ninh</h2>
        <DataTable
          caption="Cảnh báo an ninh"
          rows={alertRows.filter(alert => !eventTypeFilter || alert.type === eventTypeFilter)}
          rowKey={alert => String(alert.id)}
          emptyText="Chưa có cảnh báo."
          toolbar={
            <>
              <span className="inline-flex items-center gap-xs font-label text-label-md text-on-surface-secondary">
                <span
                  className={`h-2 w-2 rounded-full ${wsStatus === 'open' ? 'bg-emerald' : 'bg-amber'}`}
                  aria-hidden="true"
                />
                {wsStatus === 'open' ? 'Đang nhận realtime' : 'Mất kết nối realtime'}
              </span>
              <select
                className="select-field h-9 w-auto"
                aria-label="Lọc loại sự kiện"
                value={eventTypeFilter}
                onChange={event => setEventTypeFilter(event.target.value)}
              >
                <option value="">Mọi loại</option>
                {SECURITY_EVENT_TYPES.map(eventType => (
                  <option key={eventType} value={eventType}>
                    {eventType}
                  </option>
                ))}
              </select>
            </>
          }
          columns={[
            {
              key: 'createdAt',
              label: 'Thời gian',
              className: 'whitespace-nowrap tabular-nums',
              render: alert => formatDateTime(alert.createdAt),
            },
            { key: 'type', label: 'Sự kiện', className: 'font-mono text-mono-sm' },
            {
              key: 'severity',
              label: 'Mức',
              render: alert =>
                alert.severity === 'HIGH' ? (
                  <Flag icon="priority_high">{alert.severity}</Flag>
                ) : (
                  <Flag tone="neutral">{alert.severity}</Flag>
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
                <div className="flex flex-col">
                  <span className="font-mono text-mono-sm">{alert.ip ?? '—'}</span>
                  {(alert.username ?? alert.userId) && (
                    <span className="field-hint">{alert.username ?? alert.userId}</span>
                  )}
                </div>
              ),
            },
            { key: 'action', label: 'Phản ứng', render: alert => alert.action ?? '—' },
          ]}
        />
      </section>

      <section className="flex flex-col gap-md">
        <h2 className="section-title">IP đang bị chặn</h2>
        {!bans ? (
          <p className="field-hint">Cần gói M09.</p>
        ) : bans.items.length === 0 ? (
          <p className="field-hint">Không có IP nào bị chặn.</p>
        ) : (
          <DataTable
            caption="IP đang bị chặn"
            rows={bans.items}
            rowKey={ban => ban.ip}
            columns={[
              { key: 'ip', label: 'IP', className: 'font-mono text-mono-sm' },
              { key: 'reason', label: 'Lý do', render: ban => ban.reason ?? '—' },
              {
                key: 'until',
                label: 'Chặn tới',
                className: 'whitespace-nowrap tabular-nums',
                render: ban => formatDateTime(ban.until),
              },
              {
                key: 'actions',
                label: 'Thao tác',
                render: ban => (
                  <button className="btn-secondary btn-sm" onClick={() => unban(ban.ip)}>
                    Gỡ chặn
                  </button>
                ),
              },
            ]}
          />
        )}
        <Notice tone="info">
          Mỗi IP có điểm nghi ngờ, giảm 1 điểm mỗi 10 giây. Từ 20 điểm trở lên thì chặn IP 10 phút và đóng mọi
          kết nối của IP đó.
        </Notice>
      </section>
    </div>
  );
}
