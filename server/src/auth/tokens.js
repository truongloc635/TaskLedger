// Ký và kiểm tra JWT (mục 10.1). Chỉ chấp nhận HS256 để chặn tấn công đổi thuật toán ("alg": "none").
// Mỗi loại token có trường typ riêng: token tạm của bước 2FA không dùng thay access token được.
import jwt from 'jsonwebtoken';
import { config } from '../config.js';

export const ACCESS_TTL_SEC = 15 * 60; // phiên thật
export const PRE2FA_TTL_SEC = 5 * 60; // phiên tạm: đã đúng mật khẩu, đang chờ mã 2FA

const sign = (userId, typ, ttl) =>
  jwt.sign({ sub: userId, typ }, config.jwtSecret, { algorithm: 'HS256', expiresIn: ttl });

/** Trả userId nếu token hợp lệ và đúng loại; null nếu thiếu, hết hạn, sai chữ ký hoặc sai loại. */
function verify(token, typ) {
  if (typeof token !== 'string' || !token) return null;
  try {
    const payload = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] });
    return payload.typ === typ && typeof payload.sub === 'string' ? payload.sub : null;
  } catch {
    return null;
  }
}

export const signAccessToken = userId => sign(userId, 'access', ACCESS_TTL_SEC);
export const verifyAccessToken = token => verify(token, 'access');
export const signPre2faToken = userId => sign(userId, 'pre2fa', PRE2FA_TTL_SEC);
export const verifyPre2faToken = token => verify(token, 'pre2fa');
