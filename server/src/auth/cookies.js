// Tên và thuộc tính cookie phiên (mục 10.1). Mọi cookie phiên dùng chung bộ thuộc tính an toàn.
import { ACCESS_TTL_SEC } from './tokens.js';

export const ACCESS_COOKIE = 'tl_at';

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
