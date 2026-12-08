// Tên và thuộc tính cookie phiên (mục 10.1). Mọi cookie phiên dùng chung bộ thuộc tính an toàn.
import { ACCESS_TTL_SEC, PRE2FA_TTL_SEC, REFRESH_TTL_SEC } from './tokens.js';

export const ACCESS_COOKIE = 'tl_at';
// Cookie phiên tạm chỉ gửi kèm request tới /api/v1/auth/..., không đi theo API nghiệp vụ.
// Path phải là tiền tố của /api/v1/auth/login (nơi đặt cookie): một số client (.NET, PowerShell 5.1)
// âm thầm bỏ cookie có Path hẹp hơn đường dẫn đã đặt nó, dù trình duyệt vẫn nhận.
export const PRE2FA_COOKIE = 'tl_pre';
const PRE2FA_PATH = '/api/v1/auth';
// Refresh token 7 ngày: chỉ gửi tới /api/v1/auth/... (refresh, logout), không đi theo API nghiệp vụ,
// nên một lỗ hổng ở API khác (ví dụ log header) không làm lộ nó.
export const REFRESH_COOKIE = 'tl_rt';
const REFRESH_PATH = '/api/v1/auth';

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

export function setRefreshCookie(res, token) {
  res.cookie(REFRESH_COOKIE, token, { ...BASE, path: REFRESH_PATH, maxAge: REFRESH_TTL_SEC * 1000 });
}

export function clearRefreshCookie(res) {
  res.clearCookie(REFRESH_COOKIE, { ...BASE, path: REFRESH_PATH });
}

/** Đặt cặp cookie phiên mới (đăng nhập, xoay vòng). */
export function setSessionCookies(res, { access, refresh }) {
  setAccessCookie(res, access);
  setRefreshCookie(res, refresh);
}

/** Xóa mọi cookie phiên. */
export function clearSessionCookies(res) {
  clearAccessCookie(res);
  clearRefreshCookie(res);
  clearPre2faCookie(res);
}
