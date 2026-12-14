// Ký và kiểm tra JWT (identity/infra, cài đặt port TokenService; mục 10.1). Chỉ chấp nhận HS256 để chặn tấn công đổi thuật toán ("alg": "none").
// Mỗi loại token có trường typ riêng: token tạm của bước 2FA không dùng thay access token được.
import { createHash } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { config } from '../../../platform/config.js';

export const ACCESS_TTL_SEC = 15 * 60; // phiên thật
export const PRE2FA_TTL_SEC = 5 * 60; // phiên tạm: đã đúng mật khẩu, đang chờ mã 2FA
export const REFRESH_TTL_SEC = 7 * 24 * 60 * 60; // refresh token (lưu trong DB, không phải JWT)

const sign = (claims, ttl) => jwt.sign(claims, config.jwtSecret, { algorithm: 'HS256', expiresIn: ttl });

/** Trả payload nếu token hợp lệ và đúng loại; null nếu thiếu, hết hạn, sai chữ ký hoặc sai loại. */
function verify(token, typ) {
  if (typeof token !== 'string' || !token) return null;
  try {
    const payload = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] });
    return payload.typ === typ && typeof payload.sub === 'string' ? payload : null;
  } catch {
    return null;
  }
}

// Access token mang sid = family_id của phiên (GĐ5): requireSession kiểm phiên còn sống ở mỗi
// request, nên đăng xuất hay thu hồi phiên có tác dụng ngay, không chờ token 15 phút hết hạn.
export const signAccessToken = (userId, sid) => sign({ sub: userId, typ: 'access', sid }, ACCESS_TTL_SEC);
/** Trả { userId, sid } hoặc null. */
export function verifyAccessToken(token) {
  const p = verify(token, 'access');
  return p && typeof p.sid === 'string' ? { userId: p.sub, sid: p.sid } : null;
}

// Token tạm gắn với mật khẩu đã dùng ở bước 1 (trường pwv): đổi mật khẩu trong 5 phút chờ mã 2FA
// (Quản trị viên đặt lại, hoặc người dùng tự đổi ở máy khác) thì token tạm của mật khẩu cũ hết
// hiệu lực. pwv là SHA-256 của chuỗi hash argon2, không để lộ chính hash đó.
const passwordVersion = passwordHash =>
  createHash('sha256').update(String(passwordHash)).digest('base64url').slice(0, 22);

export const signPre2faToken = (userId, passwordHash) =>
  sign({ sub: userId, typ: 'pre2fa', pwv: passwordVersion(passwordHash) }, PRE2FA_TTL_SEC);

/** Trả userId nếu token tạm hợp lệ VÀ mật khẩu chưa đổi kể từ lúc cấp; null nếu không. */
export function verifyPre2faToken(token, currentPasswordHash) {
  const p = verify(token, 'pre2fa');
  return p && p.pwv === passwordVersion(currentPasswordHash) ? p.sub : null;
}
/** Chỉ đọc userId (chưa kiểm mật khẩu) để còn tải user từ DB. */
export const pre2faSubject = token => verify(token, 'pre2fa')?.sub ?? null;
