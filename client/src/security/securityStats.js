// Hàm thuần cho màn giám sát an ninh (SC15): giữ chuỗi 60 giây gần nhất và dựng điểm cho biểu đồ.
// Tách khỏi React để test riêng.

export const STATS_WINDOW_SECONDS = 60;

/** Loại sự kiện an ninh (mục 11.4) và mức độ, để lọc và tô màu. */
export const SECURITY_EVENT_TYPES = [
  'RATE_LIMIT',
  'INVALID_JSON',
  'SCHEMA_INVALID',
  'TYPE_NOT_ALLOWED',
  'SPOOF_FIELD',
  'SQLI_PATTERN',
  'REPLAY',
  'ROOM_FORBIDDEN',
  'OVERSIZE',
  'CONN_LIMIT',
  'BAD_ORIGIN',
  'BAD_TICKET',
  'IDLE_TIMEOUT',
  'CLIENT_XSS_REPORT',
  'IP_BANNED',
];

/** Thêm một mẫu, giữ đúng `windowSize` mẫu gần nhất (cũ nhất bị đẩy ra). */
export function appendSample(series, value, windowSize = STATS_WINDOW_SECONDS) {
  const nextSeries = [...series, Number.isFinite(value) ? value : 0];
  return nextSeries.length > windowSize ? nextSeries.slice(nextSeries.length - windowSize) : nextSeries;
}

/**
 * Điểm "x,y x,y ..." cho <polyline> trong khung width × height. Trục y tự co giãn theo đỉnh (tối thiểu
 * minPeak để lúc yên tĩnh đường không nhảy lên sát trần vì vài tin lẻ).
 */
export function buildSparklinePoints(series, { width = 600, height = 130, padding = 5, minPeak = 20 } = {}) {
  if (series.length === 0) return { points: '', peak: minPeak };
  const peak = Math.max(minPeak, ...series);
  const stepX = series.length > 1 ? width / (STATS_WINDOW_SECONDS - 1) : 0;
  const offsetX = (STATS_WINDOW_SECONDS - series.length) * stepX; // dữ liệu mới nhất luôn ở mép phải
  const points = series
    .map((value, index) => {
      const x = offsetX + index * stepX;
      const y = height - padding - (value / peak) * (height - 2 * padding);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  return { points, peak };
}
