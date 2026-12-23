// SC06B Tổng quan và Lịch hạn chót (giao diện 2.0, bản mẫu sc_06b). Lãnh đạo và Nhân viên.
//
// Hai nguồn dữ liệu:
//   - GET /tasks/stats: server ĐẾM theo các cột không mã hóa (trạng thái, cấp mật, hạn chót), không đọc
//     được nội dung nên chỉ trả con số.
//   - GET /tasks/deadlines?from=&to=: việc chưa kết thúc có hạn chót trong khoảng ngày, tiêu đề vẫn là
//     bản mã; trình duyệt mở khóa nhiệm vụ rồi giải tiêu đề như ở danh sách nhiệm vụ.
// Lịch tải theo THÁNG đang xem (6 tuần của lưới tháng, tối đa 42 ngày); tuần đang xem nằm trong tháng đó.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, apiErrorMessage } from '../api/client.js';
import { useSession } from '../session.jsx';
import { useWsMessages } from '../ws/WsProvider.jsx';
import { Icon } from '../components/Icon.jsx';
import { Notice } from '../components/Notice.jsx';
import { PageHeader } from '../components/PageHeader.jsx';
import { CLEARANCE_LABEL, STATUS_LABEL, deadlineToMs } from '../labels.js';
import { decryptTitleSafely } from '../tasks/taskCrypto.js';
import {
  addDays,
  dayKeyOf,
  isSameDay,
  isoWeekNumber,
  monthGridDays,
  startOfWeek,
} from '../tasks/calendarDates.js';

const WEEKDAY_SHORT = ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'];

/** Màu trạng thái trên biểu đồ tròn: mã màu lấy từ tailwind.config.js (SVG cần mã màu, không dùng class). */
const STATUS_CHART = [
  { status: 'COMPLETED', color: '#1FAF67', dot: 'bg-emerald' },
  { status: 'IN_PROGRESS', color: '#D97706', dot: 'bg-amber' },
  { status: 'SUBMITTED', color: '#4F46E5', dot: 'bg-indigo' },
  { status: 'ASSIGNED', color: '#2563EB', dot: 'bg-sky' },
];

/** Màu theo cấp mật, giống nhãn Stamp: Tuyệt mật đỏ, Tối mật vàng, Mật xám. */
const CLEARANCE_STYLE = {
  3: { bar: 'bg-crimson', chip: 'border-l-crimson bg-crimson-surface text-crimson-dark', dot: 'bg-crimson' },
  2: { bar: 'bg-amber', chip: 'border-l-amber bg-amber-surface text-amber-dark', dot: 'bg-amber' },
  1: {
    bar: 'bg-on-surface-secondary',
    chip: 'border-l-on-surface-secondary bg-surface-subtle text-slate-badge-text',
    dot: 'bg-on-surface-secondary',
  },
};

const formatTime = ms => new Date(ms).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });

// ---------- Thẻ số liệu ----------

/**
 * Biểu đồ tròn trạng thái. Mỗi trạng thái là một vòng tròn cùng tâm, vẽ bằng stroke-dasharray: chu vi
 * vòng bán kính 15.915 xấp xỉ 100, nên "30 70" nghĩa là tô 30% chu vi. stroke-dashoffset âm dời điểm bắt
 * đầu sang sau phần của trạng thái trước.
 */
function StatusDonut({ byStatus }) {
  const openAndDone = STATUS_CHART.reduce((sum, item) => sum + byStatus[item.status], 0);
  let offset = 0;
  return (
    <div className="flex flex-wrap items-center gap-xl">
      <div className="relative h-36 w-36 shrink-0">
        <svg
          viewBox="0 0 36 36"
          className="h-full w-full -rotate-90"
          role="img"
          aria-label="Biểu đồ trạng thái nhiệm vụ"
        >
          <circle cx="18" cy="18" r="15.915" fill="none" stroke="#E5E9F0" strokeWidth="3.5" />
          {openAndDone > 0 &&
            STATUS_CHART.map(item => {
              const percent = (byStatus[item.status] / openAndDone) * 100;
              const circle = (
                <circle
                  key={item.status}
                  cx="18"
                  cy="18"
                  r="15.915"
                  fill="none"
                  stroke={item.color}
                  strokeWidth="3.5"
                  strokeDasharray={`${percent} ${100 - percent}`}
                  strokeDashoffset={-offset}
                />
              );
              offset += percent;
              return circle;
            })}
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span className="font-kpi text-kpi-lg tabular-nums text-on-surface">{openAndDone}</span>
          <span className="font-label text-label-sm text-on-surface-secondary">nhiệm vụ</span>
        </div>
      </div>
      <ul className="flex flex-col gap-sm">
        {STATUS_CHART.map(item => (
          <li key={item.status} className="flex items-center gap-sm font-body text-body-sm text-on-surface">
            <span className={`h-2.5 w-2.5 rounded-full ${item.dot}`} aria-hidden="true" />
            <span className="w-32">{STATUS_LABEL[item.status]}</span>
            <span className="font-title tabular-nums">{byStatus[item.status]}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Thanh ngang theo cấp mật (chỉ việc đang mở), độ dài theo phần trăm. */
function ClearanceBars({ byClassification }) {
  const openTotal = byClassification[1] + byClassification[2] + byClassification[3];
  return (
    <ul className="flex flex-col gap-lg">
      {[3, 2, 1].map(level => {
        const count = byClassification[level];
        const percent = openTotal ? Math.round((count / openTotal) * 100) : 0;
        return (
          <li key={level} className="flex flex-col gap-xs">
            <div className="flex items-center justify-between font-body text-body-sm">
              <span className="font-title text-on-surface">{CLEARANCE_LABEL[level]}</span>
              <span className="tabular-nums text-on-surface-secondary">
                {count} ({percent}%)
              </span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-surface-subtle">
              {/* Bề rộng thanh tính lúc chạy nên phải dùng style; Tailwind chỉ sinh class viết sẵn trong code. */}
              <div
                className={`h-full rounded-full ${CLEARANCE_STYLE[level].bar}`}
                style={{ width: `${percent}%` }}
              />
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function SummaryTile({ label, value, hint, icon, tone }) {
  return (
    <article className="panel-card flex items-center gap-md p-lg">
      <span className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-sm ${tone}`}>
        <Icon name={icon} className="text-headline-md" />
      </span>
      <div className="flex flex-col">
        <span className="font-title text-title-sm text-on-surface-secondary">{label}</span>
        <span className="font-kpi text-headline-lg tabular-nums text-on-surface">{value}</span>
        {hint && <span className="font-label text-label-sm text-on-surface-secondary">{hint}</span>}
      </div>
    </article>
  );
}

// ---------- Trang ----------

export function OverviewPage() {
  const { user } = useSession();
  const isLeader = user.role === 'LEADER';
  const [stats, setStats] = useState(null);
  const [weekStart, setWeekStart] = useState(() => startOfWeek(new Date()));
  const [monthDate, setMonthDate] = useState(() => new Date());
  const [deadlineTasks, setDeadlineTasks] = useState([]);
  const [visibleLevels, setVisibleLevels] = useState({ 1: true, 2: true, 3: true });
  const [errorMessage, setErrorMessage] = useState('');
  const [isCalendarLoading, setIsCalendarLoading] = useState(true);

  const gridDays = useMemo(() => monthGridDays(monthDate), [monthDate]);

  const loadStats = useCallback(async () => {
    try {
      setStats((await api.get('/tasks/stats')).data);
    } catch (error) {
      setErrorMessage(apiErrorMessage(error));
    }
  }, []);

  // Tải lịch cho cả lưới tháng (42 ngày) MỘT lần, rồi tuần nào trong tháng cũng lọc tại chỗ.
  const loadDeadlines = useCallback(async () => {
    setIsCalendarLoading(true);
    try {
      const { data } = await api.get('/tasks/deadlines', {
        params: { from: gridDays[0].toISOString(), to: addDays(gridDays[41], 1).toISOString() },
      });
      const decryptedItems = await Promise.all(
        data.items.map(async task => ({
          ...task,
          title: await decryptTitleSafely(task, user.id),
          deadlineMs: deadlineToMs(task.deadline),
        })),
      );
      setDeadlineTasks(decryptedItems);
    } catch (error) {
      setErrorMessage(apiErrorMessage(error));
    } finally {
      setIsCalendarLoading(false);
    }
  }, [gridDays, user.id]);

  useEffect(() => {
    loadStats();
  }, [loadStats]);
  useEffect(() => {
    loadDeadlines();
  }, [loadDeadlines]);

  // Có nhiệm vụ đổi trạng thái hay được giao mới: cập nhật cả số liệu lẫn lịch.
  useWsMessages(message => {
    if (message.type === 'task.updated' || message.type === 'notify') {
      loadStats();
      loadDeadlines();
    }
  });

  /** Chọn tuần mới; tuần đó sang tháng khác thì đổi luôn tháng đang xem (lịch tự tải lại). */
  const goToWeek = newWeekStart => {
    setWeekStart(newWeekStart);
    const weekThursday = addDays(newWeekStart, 3); // tháng của tuần = tháng chứa thứ Năm của tuần đó
    if (
      weekThursday.getMonth() !== monthDate.getMonth() ||
      weekThursday.getFullYear() !== monthDate.getFullYear()
    )
      setMonthDate(weekThursday);
  };

  const filteredTasks = deadlineTasks.filter(task => visibleLevels[task.classification]);
  const tasksByDay = new Map();
  for (const task of filteredTasks) {
    const dayKey = dayKeyOf(new Date(task.deadlineMs));
    tasksByDay.set(dayKey, [...(tasksByDay.get(dayKey) ?? []), task]);
  }
  const weekDays = Array.from({ length: 7 }, (_, index) => addDays(weekStart, index));
  const today = new Date();
  const countByLevel = level => deadlineTasks.filter(task => task.classification === level).length;
  const onTimePercent =
    stats?.completed > 0 ? `${Math.round((stats.completedOnTime / stats.completed) * 1000) / 10}%` : '—';

  return (
    <div className="flex flex-col gap-xl">
      <PageHeader
        eyebrow="Tổng quan"
        title="Tổng hợp nhiệm vụ"
        subtitle={
          isLeader
            ? 'Số liệu các nhiệm vụ bạn đã giao. Server chỉ đếm theo trạng thái, cấp mật, hạn chót; tiêu đề giải mã trên trình duyệt.'
            : 'Số liệu các nhiệm vụ bạn được giao. Tiêu đề giải mã trên trình duyệt.'
        }
      />

      {errorMessage && <Notice tone="bad">{errorMessage}</Notice>}

      {stats && (
        <>
          <section className="grid grid-cols-1 gap-lg sm:grid-cols-3" aria-label="Số liệu chính">
            <SummaryTile
              label="Tổng nhiệm vụ"
              value={stats.total}
              icon="assignment"
              tone="bg-sky-surface text-sky"
            />
            <SummaryTile
              label="Cảnh báo quá hạn"
              value={stats.overdue}
              hint={stats.overdue > 0 ? 'Cần xử lý ngay' : 'Không có việc quá hạn'}
              icon="schedule_send"
              tone="bg-crimson-surface text-crimson"
            />
            {isLeader ? (
              <SummaryTile
                label="Hoàn thành đúng hạn"
                value={onTimePercent}
                hint={`${stats.completedOnTime}/${stats.completed} việc đã hoàn thành`}
                icon="task_alt"
                tone="bg-emerald-surface text-emerald-dark"
              />
            ) : (
              <SummaryTile
                label="Đã hoàn thành"
                value={stats.byStatus.COMPLETED}
                icon="task_alt"
                tone="bg-emerald-surface text-emerald-dark"
              />
            )}
          </section>

          <section className="grid grid-cols-1 gap-lg lg:grid-cols-2">
            <article className="panel-card flex flex-col gap-lg p-xl">
              <h2 className="section-title">Trạng thái nhiệm vụ</h2>
              <StatusDonut byStatus={stats.byStatus} />
            </article>
            <article className="panel-card flex flex-col gap-lg p-xl">
              <div className="flex flex-col gap-xs">
                <h2 className="section-title">Phân bổ theo cấp mật</h2>
                <p className="field-hint">Chỉ tính nhiệm vụ chưa kết thúc.</p>
              </div>
              <ClearanceBars byClassification={stats.byClassification} />
            </article>
          </section>
        </>
      )}

      <section className="grid grid-cols-1 items-start gap-lg lg:grid-cols-12">
        <aside className="panel-card flex flex-col gap-xl p-lg lg:col-span-4 xl:col-span-3">
          <div className="flex flex-col gap-md">
            <div className="flex items-center justify-between">
              <h2 className="font-title text-title-sm text-on-surface">
                Tháng {monthDate.getMonth() + 1}, {monthDate.getFullYear()}
              </h2>
              <div className="flex items-center gap-xs">
                <button
                  type="button"
                  aria-label="Tháng trước"
                  className="rounded p-xs text-on-surface-secondary hover:bg-surface-subtle"
                  onClick={() => setMonthDate(new Date(monthDate.getFullYear(), monthDate.getMonth() - 1, 1))}
                >
                  <Icon name="chevron_left" className="text-headline-md" />
                </button>
                <button
                  type="button"
                  aria-label="Tháng sau"
                  className="rounded p-xs text-on-surface-secondary hover:bg-surface-subtle"
                  onClick={() => setMonthDate(new Date(monthDate.getFullYear(), monthDate.getMonth() + 1, 1))}
                >
                  <Icon name="chevron_right" className="text-headline-md" />
                </button>
              </div>
            </div>
            <div className="grid grid-cols-7 gap-xs text-center font-label text-label-sm text-on-surface-secondary">
              {WEEKDAY_SHORT.map(weekday => (
                <span key={weekday}>{weekday}</span>
              ))}
            </div>
            <div className="grid grid-cols-7 gap-xs text-center font-label text-label-md tabular-nums">
              {gridDays.map(day => {
                const isOtherMonth = day.getMonth() !== monthDate.getMonth();
                const isInWeek = day >= weekStart && day < addDays(weekStart, 7);
                const dayTasks = tasksByDay.get(dayKeyOf(day)) ?? [];
                return (
                  <button
                    key={day.toISOString()}
                    type="button"
                    onClick={() => setWeekStart(startOfWeek(day))}
                    aria-label={`Ngày ${day.getDate()}/${day.getMonth() + 1}, ${dayTasks.length} hạn chót`}
                    className={`relative flex h-9 flex-col items-center justify-center rounded-sm transition-colors ${
                      isSameDay(day, today)
                        ? 'bg-primary text-on-primary'
                        : isInWeek
                          ? 'bg-emerald-surface text-emerald-dark'
                          : isOtherMonth
                            ? 'text-on-surface-muted hover:bg-surface-subtle'
                            : 'text-on-surface hover:bg-surface-subtle'
                    }`}
                  >
                    {day.getDate()}
                    {dayTasks.length > 0 && (
                      <span className="absolute bottom-1 flex gap-px" aria-hidden="true">
                        {dayTasks.slice(0, 3).map(task => (
                          <span
                            key={task.id}
                            className={`h-1 w-1 rounded-full ${CLEARANCE_STYLE[task.classification].dot}`}
                          />
                        ))}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          <fieldset className="flex flex-col gap-sm border-t border-outline pt-lg">
            <legend className="mb-sm font-label text-label-sm uppercase tracking-wider text-on-surface-secondary">
              Lọc theo cấp mật
            </legend>
            {[3, 2, 1].map(level => (
              <label
                key={level}
                className="flex cursor-pointer items-center justify-between gap-sm font-body text-body-sm text-on-surface"
              >
                <span className="flex items-center gap-sm">
                  <input
                    type="checkbox"
                    className="rounded border-outline-strong text-primary focus:ring-primary"
                    checked={visibleLevels[level]}
                    onChange={event =>
                      setVisibleLevels(current => ({ ...current, [level]: event.target.checked }))
                    }
                  />
                  <span className={`h-2 w-2 rounded-full ${CLEARANCE_STYLE[level].dot}`} aria-hidden="true" />
                  {CLEARANCE_LABEL[level]}
                </span>
                <span className="font-label text-label-md tabular-nums text-on-surface-secondary">
                  {countByLevel(level)}
                </span>
              </label>
            ))}
          </fieldset>
        </aside>

        <section className="panel-card flex flex-col gap-lg p-xl lg:col-span-8 xl:col-span-9">
          <div className="flex flex-wrap items-center justify-between gap-md">
            <h2 className="section-title">
              Tuần {isoWeekNumber(weekStart)} · Tháng {addDays(weekStart, 3).getMonth() + 1},{' '}
              {addDays(weekStart, 3).getFullYear()}
            </h2>
            <div className="flex items-center gap-sm">
              <button
                type="button"
                aria-label="Tuần trước"
                className="rounded border border-outline p-xs hover:bg-surface-subtle"
                onClick={() => goToWeek(addDays(weekStart, -7))}
              >
                <Icon name="chevron_left" className="text-headline-md" />
              </button>
              <button
                type="button"
                aria-label="Tuần sau"
                className="rounded border border-outline p-xs hover:bg-surface-subtle"
                onClick={() => goToWeek(addDays(weekStart, 7))}
              >
                <Icon name="chevron_right" className="text-headline-md" />
              </button>
              <button
                type="button"
                className="rounded-sm border border-emerald-border bg-emerald-surface px-md py-xs font-label text-label-md text-emerald-dark"
                onClick={() => goToWeek(startOfWeek(new Date()))}
              >
                Hôm nay
              </button>
            </div>
          </div>

          {isCalendarLoading && <p className="field-hint">Đang tải và giải mã lịch…</p>}

          {/* Màn rộng: 7 cột như lịch tuần. Màn hẹp: xếp các ngày thành danh sách dọc cho dễ đọc. */}
          <div className="grid grid-cols-1 gap-md border-t border-outline pt-md md:grid-cols-7">
            {weekDays.map(day => {
              const dayTasks = tasksByDay.get(dayKeyOf(day)) ?? [];
              const isToday = isSameDay(day, today);
              return (
                <div key={day.toISOString()} className="flex min-h-[8rem] flex-col gap-sm">
                  <div
                    className={`flex items-center gap-xs font-label text-label-md ${
                      isToday ? 'text-primary' : 'text-on-surface-secondary'
                    }`}
                  >
                    <span>{WEEKDAY_SHORT[(day.getDay() + 6) % 7]}</span>
                    <span className="tabular-nums">
                      · {day.getDate()}/{day.getMonth() + 1}
                    </span>
                    {isToday && <span className="font-title">(Hôm nay)</span>}
                  </div>
                  {dayTasks.map(task => (
                    <Link
                      key={task.id}
                      to={`/nhiem-vu/${task.id}`}
                      className={`flex flex-col gap-xs rounded-sm border-l-4 p-sm transition-opacity hover:opacity-80 ${
                        CLEARANCE_STYLE[task.classification].chip
                      }`}
                    >
                      <span className="line-clamp-2 font-title text-title-sm">
                        {task.title ?? 'Không giải mã được'}
                      </span>
                      <span className="font-label text-label-sm tabular-nums">
                        {formatTime(task.deadlineMs)} · {CLEARANCE_LABEL[task.classification]}
                      </span>
                    </Link>
                  ))}
                  {dayTasks.length === 0 && !isCalendarLoading && (
                    <span className="font-label text-label-sm text-on-surface-muted">Không có hạn chót</span>
                  )}
                </div>
              );
            })}
          </div>
          <p className="field-hint">Chỉ hiện nhiệm vụ chưa kết thúc. Bấm vào một nhiệm vụ để mở chi tiết.</p>
        </section>
      </section>
    </div>
  );
}
