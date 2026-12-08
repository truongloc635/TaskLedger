// Ký và kiểm tra JWT (mục 10.1). Chỉ chấp nhận HS256 để chặn tấn công đổi thuật toán ("alg": "none").
import jwt from 'jsonwebtoken';
import { config } from '../config.js';

export const ACCESS_TTL_SEC = 15 * 60;

export function signAccessToken(userId) {
  return jwt.sign({ sub: userId, typ: 'access' }, config.jwtSecret, {
    algorithm: 'HS256',
    expiresIn: ACCESS_TTL_SEC,
  });
}

/** Trả userId nếu token hợp lệ, null nếu thiếu, hết hạn, sai chữ ký hoặc sai loại. */
export function verifyAccessToken(token) {
  if (typeof token !== 'string' || !token) return null;
  try {
    const payload = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] });
    return payload.typ === 'access' && typeof payload.sub === 'string' ? payload.sub : null;
  } catch {
    return null;
  }
}
