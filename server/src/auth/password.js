// Băm và kiểm tra mật khẩu bằng Argon2id (mục 10.1, M02-R02).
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
