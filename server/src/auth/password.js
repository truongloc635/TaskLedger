// Băm và kiểm tra mật khẩu bằng Argon2id (mục 10.1, M02-R02).
import { randomBytes, randomInt } from 'node:crypto';
import argon2 from 'argon2';
import { passwordProblems } from '@taskledger/shared';

// memoryCost 19 MiB, timeCost 2: khuyến nghị tối thiểu của OWASP cho Argon2id.
export const ARGON2_OPTS = Object.freeze({
  type: argon2.argon2id,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
});

export const hashPassword = password => argon2.hash(password, ARGON2_OPTS);

// Hash của một mật khẩu ngẫu nhiên không ai biết, cùng tham số với hash thật.
// Khi username không tồn tại, server vẫn kiểm tra mật khẩu với hash này để thời gian phản hồi
// giống hệt trường hợp sai mật khẩu: kẻ tấn công không đo thời gian để dò tài khoản được.
const DUMMY_HASH = await hashPassword(randomBytes(32).toString('base64'));

/**
 * So mật khẩu với hash. hash = null (không có user) thì vẫn tốn cùng thời gian và luôn trả false.
 * Hash hỏng trong DB cũng trả false thay vì ném lỗi.
 */
export async function verifyPassword(hash, password) {
  try {
    const ok = await argon2.verify(hash || DUMMY_HASH, password);
    return Boolean(hash) && ok;
  } catch {
    return false;
  }
}

// ---------- Mật khẩu tạm (Quản trị viên tạo tài khoản, đặt lại mật khẩu: US-10) ----------

// Bỏ các ký tự dễ đọc nhầm khi đọc cho người dùng (0/O, 1/l/I)
const GROUPS = ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnopqrstuvwxyz', '23456789', '@#$%&*+=?'];
const ALL = GROUPS.join('');
export const TEMP_PASSWORD_LENGTH = 16;

/**
 * Sinh mật khẩu tạm ngẫu nhiên bằng crypto.randomInt (không dùng Math.random), đủ mọi nhóm ký tự
 * của chính sách mật khẩu và không chứa username. Khoảng 95 bit ngẫu nhiên.
 */
export function generateTempPassword(username = '') {
  for (;;) {
    const chars = GROUPS.map(g => g[randomInt(g.length)]);
    while (chars.length < TEMP_PASSWORD_LENGTH) chars.push(ALL[randomInt(ALL.length)]);
    // Xáo trộn Fisher-Yates để 4 ký tự bắt buộc không luôn nằm đầu chuỗi
    for (let i = chars.length - 1; i > 0; i--) {
      const j = randomInt(i + 1);
      [chars[i], chars[j]] = [chars[j], chars[i]];
    }
    const password = chars.join('');
    if (passwordProblems(password, username).length === 0) return password;
  }
}
