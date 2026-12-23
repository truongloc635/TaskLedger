// Tiện ích ngày của lịch hạn chót (SC06B) và cách đọc hạn chót từ server (labels.js).
import { describe, test, expect } from 'vitest';
import { startOfWeek, monthGridDays, isoWeekNumber, dayKeyOf } from '../../src/tasks/calendarDates.js';
import { deadlineToMs, isOverdue } from '../../src/labels.js';

describe('calendarDates', () => {
  test('tuần bắt đầu từ thứ Hai, kể cả khi hôm nay là Chủ nhật', () => {
    const sunday = new Date(2026, 11, 27); // Chủ nhật 27/12/2026
    expect(dayKeyOf(startOfWeek(sunday))).toBe('2026-12-21');
    expect(dayKeyOf(startOfWeek(new Date(2026, 11, 21)))).toBe('2026-12-21');
  });

  test('lưới tháng có 42 ô, bắt đầu từ thứ Hai trước ngày 1', () => {
    const days = monthGridDays(new Date(2026, 11, 15)); // tháng 12/2026, ngày 1 là thứ Ba
    expect(days).toHaveLength(42);
    expect(dayKeyOf(days[0])).toBe('2026-11-30');
    expect(dayKeyOf(days[41])).toBe('2027-1-10');
  });

  test('số tuần ISO như bản mẫu ("Tuần 51" chứa 17/12/2026)', () => {
    expect(isoWeekNumber(new Date(2026, 11, 17))).toBe(51);
    expect(isoWeekNumber(new Date(2027, 0, 1))).toBe(53); // 1/1/2027 thuộc tuần cuối của 2026
  });
});

describe('deadlineToMs', () => {
  test('đọc được cả chuỗi ISO (server trả) lẫn số giây (form giao việc)', () => {
    expect(deadlineToMs('2026-12-24T10:00:00.000Z')).toBe(Date.UTC(2026, 11, 24, 10));
    expect(deadlineToMs(1_798_106_400)).toBe(1_798_106_400_000);
  });

  test('isOverdue dùng được với hạn chót dạng chuỗi ISO', () => {
    const now = Date.UTC(2026, 11, 25);
    expect(isOverdue({ status: 'IN_PROGRESS', deadline: '2026-12-24T10:00:00.000Z' }, now)).toBe(true);
    expect(isOverdue({ status: 'COMPLETED', deadline: '2026-12-24T10:00:00.000Z' }, now)).toBe(false);
  });
});
