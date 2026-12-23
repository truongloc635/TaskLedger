// Tiện ích ngày cho lịch hạn chót (SC06B). Tính theo GIỜ MÁY người dùng (lịch hiển thị cho người ở
// Việt Nam xem), tách khỏi trang để test riêng được (test/tasks/calendarDates.test.js).

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** 0 giờ của ngày chứa `date`. */
export const startOfDay = date => new Date(date.getFullYear(), date.getMonth(), date.getDate());
/** Thứ Hai của tuần chứa `date`. getDay(): Chủ nhật = 0, nên đổi để thứ Hai = 0. */
export const startOfWeek = date => {
  const dayStart = startOfDay(date);
  const mondayOffset = (dayStart.getDay() + 6) % 7;
  return new Date(dayStart.getFullYear(), dayStart.getMonth(), dayStart.getDate() - mondayOffset);
};
export const addDays = (date, days) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
export const isSameDay = (first, second) => startOfDay(first).getTime() === startOfDay(second).getTime();
/** Khóa ngày dạng "2026-12-24" để gom nhiệm vụ theo ngày. */
export const dayKeyOf = date => `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;

/** Lưới tháng: 6 tuần (42 ô) bắt đầu từ thứ Hai trước ngày 1, như lịch giấy. */
export function monthGridDays(monthDate) {
  const gridStart = startOfWeek(new Date(monthDate.getFullYear(), monthDate.getMonth(), 1));
  return Array.from({ length: 42 }, (_, index) => addDays(gridStart, index));
}

/** Số tuần trong năm (ISO 8601: tuần có thứ Năm đầu tiên của năm là tuần 1), như "Tuần 51" của bản mẫu. */
export function isoWeekNumber(date) {
  const thursday = addDays(startOfWeek(date), 3);
  const firstThursday = addDays(startOfWeek(new Date(thursday.getFullYear(), 0, 4)), 3);
  return 1 + Math.round((thursday - firstThursday) / (7 * MS_PER_DAY));
}
