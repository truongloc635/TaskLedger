// Test M07 GĐ9: chuỗi 60 giây và điểm biểu đồ tin nhắn mỗi giây (R11).
import { describe, test, expect } from 'vitest';
import {
  appendSample,
  buildSparklinePoints,
  STATS_WINDOW_SECONDS,
} from '../../src/security/securityStats.js';

describe('appendSample', () => {
  test('giữ đúng 60 mẫu gần nhất, mẫu cũ bị đẩy ra', () => {
    let series = [];
    for (let second = 1; second <= 75; second++) series = appendSample(series, second);
    expect(series).toHaveLength(STATS_WINDOW_SECONDS);
    expect(series[0]).toBe(16);
    expect(series.at(-1)).toBe(75);
  });

  test('giá trị hỏng (NaN, undefined) thành 0 để biểu đồ không vỡ', () => {
    expect(appendSample([], Number.NaN)).toEqual([0]);
    expect(appendSample([], undefined)).toEqual([0]);
  });
});

describe('buildSparklinePoints', () => {
  test('điểm mới nhất nằm sát mép phải, giá trị bằng đỉnh chạm trần trên (trừ lề)', () => {
    const series = Array.from({ length: STATS_WINDOW_SECONDS }, (_, index) => index);
    const { points, peak } = buildSparklinePoints(series);
    const lastPoint = points.split(' ').at(-1).split(',').map(Number);
    expect(peak).toBe(59);
    expect(lastPoint[0]).toBeCloseTo(600);
    expect(lastPoint[1]).toBeCloseTo(5);
  });

  test('lúc yên tĩnh trục y không co dưới 20: 2 tin mỗi giây vẫn nằm sát đáy', () => {
    const { points, peak } = buildSparklinePoints([2, 2]);
    expect(peak).toBe(20);
    const firstY = Number(points.split(' ')[0].split(',')[1]);
    expect(firstY).toBeGreaterThan(100);
  });

  test('chưa có dữ liệu thì không vẽ', () => {
    expect(buildSparklinePoints([]).points).toBe('');
  });
});
