// Tên và thuộc tính cookie phiên (mục 10.1). Mọi cookie phiên dùng chung bộ thuộc tính an toàn.
import { ACCESS_TTL_SEC, PRE2FA_TTL_SEC } from './tokens.js';

export const ACCESS_COOKIE = 'tl_at';
// Cookie phiên tạm chỉ gửi kèm request tới /api/v1/auth/..., không đi theo API nghiệp vụ.
// Path phải là tiền tố của /api/v1/auth/login (nơi đặt cookie): một số client (.NET, PowerShell 5.1)
// âm thầm bỏ cookie có Path hẹp hơn đường dẫn đã đặt nó, dù trình duyệt vẫn nhận.
export const PRE2FA_COOKIE = 'tl_pre';
const PRE2FA_PATH = '/api/v1/auth';

const BASE = Object.freeze({
  httpOnly: true, // JavaScript trên trang không đọc được (chống lấy cắp qua XSS)
  secure: true, // chỉ gửi qua HTTPS
  sameSite: 'strict', // không gửi kèm request xuất phát từ trang khác
  path: '/',
});

export function setAccessCookie(res, token) {
  res.cookie(ACCESS_COOKIE, token, { ...BASE, maxAge: ACCESS_TTL_SEC * 1000 });
}

export function clearAccessCookie(res) {
  res.clearCookie(ACCESS_COOKIE, BASE);
}

export function setPre2faCookie(res, token) {
  res.cookie(PRE2FA_COOKIE, token, { ...BASE, path: PRE2FA_PATH, maxAge: PRE2FA_TTL_SEC * 1000 });
}

export function clearPre2faCookie(res) {
  res.clearCookie(PRE2FA_COOKIE, { ...BASE, path: PRE2FA_PATH });
}
