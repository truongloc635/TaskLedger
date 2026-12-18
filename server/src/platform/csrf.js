// GĐ2 microservice: chuyển từ identity/present/http sang platform vì gateway và mọi service đều kiểm
// CSRF (gateway là cửa ngoài cùng; service kiểm thêm một lần nữa phòng khi bị gọi thẳng).
// Chống CSRF kiểu double-submit (M02-R06, mục 10 tài liệu thiết kế).
//
// Khi mở phiên (đăng nhập đủ bước, refresh), server đặt cookie "csrf": giá trị ngẫu nhiên, KHÔNG
// HttpOnly để JavaScript của chính trang đọc được. Mọi POST, PUT, PATCH, DELETE dưới /api phải gửi
// lại đúng giá trị đó trong header X-CSRF-Token. Trang của kẻ tấn công không đọc được cookie của
// localhost:8443 (same-origin policy), nên không đặt được header đúng → 403.
//
// Client (M07): đọc document.cookie lấy "csrf", gắn vào header X-CSRF-Token của mọi request ghi.
//
// Miễn kiểm: /auth/login và /auth/2fa/verify chạy TRƯỚC khi có phiên nên chưa có cookie csrf (mục 12
// tài liệu thiết kế: verify mới "đặt cookie access, refresh và csrf"). Hai endpoint này chỉ nhận JSON:
// form HTML của trang khác không gửi được application/json, còn fetch từ trang khác bị chặn ở bước
// preflight CORS (server không bật CORS).
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { httpError } from './http.js';

export const CSRF_COOKIE = 'csrf';
export const CSRF_HEADER = 'x-csrf-token';
export const CSRF_EXEMPT = new Set(['/api/v1/auth/login', '/api/v1/auth/2fa/verify']);

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export const newCsrfToken = () => randomBytes(32).toString('base64url');

function sameToken(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  // timingSafeEqual: thời gian so sánh không phụ thuộc vị trí ký tự sai đầu tiên
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Middleware gắn ở app.use('/api', csrf), TRƯỚC mọi router. */
export function csrf(req, _res, next) {
  if (SAFE_METHODS.has(req.method)) return next();
  // So nguyên đường dẫn: viết hoa hay thêm "/" cuối thì không khớp → vẫn bị kiểm (an toàn hơn)
  if (CSRF_EXEMPT.has(req.originalUrl.split('?')[0])) return next();
  if (!sameToken(req.cookies?.[CSRF_COOKIE], req.get(CSRF_HEADER))) {
    return next(httpError(403, 'CSRF_INVALID', 'Yêu cầu không hợp lệ. Vui lòng tải lại trang.'));
  }
  next();
}
