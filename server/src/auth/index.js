// Middleware xác thực và phân quyền cho mọi gói backend (M02-R09).
//
//   import { requireAuth, requireRole } from '../auth/index.js';
//   router.get('/tasks', requireAuth, handler);                       // req.user có sẵn
//   router.post('/tasks', requireAuth, requireRole(ROLE.LEADER), handler);
//
// req.user = { id, username, role, clearance, wallet }
import { ACCESS_COOKIE } from './cookies.js';
import { verifyAccessToken } from './tokens.js';
import { httpError, asyncHandler } from './errors.js';
import { findById } from '../db/users.js';

export { httpError, asyncHandler } from './errors.js';

/**
 * Bắt buộc đã đăng nhập. Đọc lại user từ DB ở mỗi request (một truy vấn theo khóa chính), nên
 * khi Quản trị viên vô hiệu hóa tài khoản hay đổi vai trò, cấp mật thì có tác dụng ngay,
 * không phải chờ access token 15 phút hết hạn.
 */
export const requireAuth = asyncHandler(async (req, _res, next) => {
  const userId = verifyAccessToken(req.cookies?.[ACCESS_COOKIE]);
  const user = userId && (await findById(userId));
  if (!user || user.status !== 'ACTIVE') {
    throw httpError(401, 'UNAUTHENTICATED', 'Bạn chưa đăng nhập hoặc phiên đã hết hạn.');
  }
  req.user = {
    id: user.id,
    username: user.username,
    role: user.role,
    clearance: user.clearance,
    wallet: user.wallet_address,
  };
  next();
});

/** Chỉ cho các vai trò được liệt kê. Đặt sau requireAuth. */
export const requireRole =
  (...roles) =>
  (req, _res, next) => {
    if (!req.user) return next(httpError(401, 'UNAUTHENTICATED', 'Bạn chưa đăng nhập.'));
    if (!roles.includes(req.user.role)) {
      return next(httpError(403, 'FORBIDDEN', 'Bạn không có quyền thực hiện thao tác này.'));
    }
    next();
  };
