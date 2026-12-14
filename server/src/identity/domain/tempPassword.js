// Mật khẩu tạm (Quản trị viên tạo tài khoản, đặt lại mật khẩu: US-10). Hàm thuần.
import { randomInt } from 'node:crypto';
import { passwordProblems } from '@taskledger/shared';

// Bỏ các ký tự dễ đọc nhầm khi đọc cho người dùng (0/O, 1/l/I)
const CHARACTER_GROUPS = ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnopqrstuvwxyz', '23456789', '@#$%&*+=?'];
const ALL_CHARACTERS = CHARACTER_GROUPS.join('');
export const TEMP_PASSWORD_LENGTH = 16;

/**
 * Sinh mật khẩu tạm ngẫu nhiên bằng crypto.randomInt (không dùng Math.random), đủ mọi nhóm ký tự
 * của chính sách mật khẩu và không chứa username. Khoảng 95 bit ngẫu nhiên.
 */
export function generateTempPassword(username = '') {
  for (;;) {
    // Mỗi nhóm một ký tự trước, để chắc chắn đủ nhóm; phần còn lại lấy bất kỳ
    const chars = CHARACTER_GROUPS.map(group => group[randomInt(group.length)]);
    while (chars.length < TEMP_PASSWORD_LENGTH) chars.push(ALL_CHARACTERS[randomInt(ALL_CHARACTERS.length)]);
    // Xáo trộn Fisher-Yates để 4 ký tự bắt buộc không luôn nằm đầu chuỗi
    for (let i = chars.length - 1; i > 0; i--) {
      const j = randomInt(i + 1);
      [chars[i], chars[j]] = [chars[j], chars[i]];
    }
    const password = chars.join('');
    if (passwordProblems(password, username).length === 0) return password;
  }
}
