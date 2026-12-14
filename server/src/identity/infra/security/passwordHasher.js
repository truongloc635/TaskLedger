// Băm và kiểm tra mật khẩu bằng Argon2id (identity/infra, cài đặt port PasswordHasher; mục 10.1, M02-R02).
// Sinh mật khẩu tạm là luật thuần, nằm ở domain/tempPassword.js.
import { randomBytes } from 'node:crypto';
import argon2 from 'argon2';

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
 * So mật khẩu người dùng gõ với hash trong database.
 *
 * Có ba trường hợp, và CẢ BA đều phải chạy argon2 một lần (tốn cùng một khoảng thời gian), nếu không kẻ
 * tấn công đo thời gian phản hồi là biết username có tồn tại hay không:
 *   1. Không có user (hash = null): so với DUMMY_HASH cho tốn thời gian, rồi luôn trả false.
 *   2. Có user, mật khẩu đúng: argon2 trả true → trả true.
 *   3. Có user, mật khẩu sai: argon2 trả false → trả false.
 * Hash trong database bị hỏng (argon2 ném lỗi) thì coi như sai mật khẩu, không làm sập request.
 */
export async function verifyPassword(hash, password) {
  const userExists = Boolean(hash);
  const hashToCompare = userExists ? hash : DUMMY_HASH;
  let passwordMatches;
  try {
    passwordMatches = await argon2.verify(hashToCompare, password);
  } catch {
    return false;
  }
  // Trường hợp 1: dù (rất khó xảy ra) mật khẩu khớp DUMMY_HASH thì vẫn không có user để đăng nhập.
  return userExists && passwordMatches;
}
