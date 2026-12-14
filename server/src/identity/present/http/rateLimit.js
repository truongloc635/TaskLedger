// Giới hạn tần suất cho các endpoint đoán mật khẩu / mã 2FA (M02-R15): 10 request mỗi phút mỗi IP.
// Bổ sung cho khóa tài khoản (GĐ3): khóa tài khoản chặn dò MỘT tài khoản, còn giới hạn theo IP chặn
// một máy dò RẢI RÁC nhiều tài khoản (mỗi tài khoản 4 lần để né khóa).
// Bộ đếm nằm trong bộ nhớ tiến trình: đủ cho một server; chạy nhiều server thì cần store dùng chung.
import { rateLimit } from 'express-rate-limit';
import { httpError } from '../../../platform/http.js';

export const AUTH_RATE_LIMIT = 10;
export const AUTH_RATE_WINDOW_MS = 60_000;

const limiter = () =>
  rateLimit({
    windowMs: AUTH_RATE_WINDOW_MS,
    limit: AUTH_RATE_LIMIT,
    standardHeaders: 'draft-7', // header RateLimit, Retry-After
    legacyHeaders: false,
    // Trả lỗi cùng định dạng { error: { code, message } } với phần còn lại của API
    handler: (_req, _res, next) =>
      next(httpError(429, 'RATE_LIMITED', 'Bạn thử quá nhiều lần. Vui lòng đợi một phút rồi thử lại.')),
  });

// Mỗi endpoint một bộ đếm: một lần đăng nhập bình thường dùng 1 lượt login + 1 lượt verify.
export const loginLimiter = limiter();
export const totpVerifyLimiter = limiter();
// Đổi mật khẩu cũng là chỗ đoán mật khẩu cũ (ví dụ kẻ cắp được phiên): giới hạn như login
export const changePasswordLimiter = limiter();
