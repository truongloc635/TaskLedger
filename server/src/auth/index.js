// Middleware xác thực và phân quyền cho mọi gói backend (M02-R07, M02-R09).
//
//   import { requireAuth, requireRole } from '../auth/index.js';
//   router.get('/tasks', requireAuth, handler);                       // req.user có sẵn
//   router.post('/tasks', requireAuth, requireRole(ROLE.LEADER), handler);
//
// req.user = { id, username, role, clearance, setupDone }
//
// requireAuth AN TOÀN THEO MẶC ĐỊNH: tài khoản chưa đổi mật khẩu tạm hoặc chưa bật 2FA bị chặn
// (403 SETUP_REQUIRED). Các gói khác chỉ cần dùng requireAuth, không thể quên bước kiểm tra này.
// requireSession cho phép cả tài khoản chưa thiết lập xong: CHỈ dùng cho /auth/me, /auth/2fa/*,
// /auth/password, /auth/logout (M02-R07).
import { ACCESS_COOKIE } from './cookies.js';
import { verifyAccessToken } from './tokens.js';
import { httpError, asyncHandler } from './errors.js';
import { findById, isSetupDone } from '../db/users.js';
import { isSessionActive } from '../db/sessions.js';

export { httpError, asyncHandler } from './errors.js';
export { csrf } from './csrf.js';
export { logAccess } from './accessLog.js';

/** Header client gửi: id người dùng mà tab đang hiển thị (xem requireSession). */
export const EXPECTED_USER_HEADER = 'x-taskledger-user';

/**
 * Bắt buộc có phiên hợp lệ. Đọc lại user từ DB và kiểm phiên (sid) còn sống ở mỗi request, nên
 * khi đăng xuất, thu hồi phiên, Quản trị viên vô hiệu hóa tài khoản hay đổi vai trò, cấp mật thì
 * có tác dụng ngay, không phải chờ access token 15 phút hết hạn.
 */
export const requireSession = asyncHandler(async (req, _res, next) => {
  const claims = verifyAccessToken(req.cookies?.[ACCESS_COOKIE]);
  const [user, alive] = claims
    ? await Promise.all([findById(claims.userId), isSessionActive(claims.sid, claims.userId)])
    : [];
  if (!user || user.status !== 'ACTIVE' || !alive) {
    throw httpError(401, 'UNAUTHENTICATED', 'Bạn chưa đăng nhập hoặc phiên đã hết hạn.');
  }
  // Cookie phiên dùng chung cho MỌI tab của một trình duyệt. Tab 1 đang hiện Lãnh đạo, tab 2 đăng
  // nhập Nhân viên thì cookie bị ghi đè: request của tab 1 mang danh Nhân viên mà giao diện không
  // biết, nên bị 403 "không có quyền" hoặc tải nhầm danh sách của người khác. Client gửi kèm id người
  // dùng mà tab đang hiển thị; khác chủ cookie thì từ chối bằng mã riêng (409, không phải 401/403) để
  // client biết là "trình duyệt đã đổi tài khoản" và chuyển tab sang đúng người, không làm gì dưới
  // danh nghĩa người khác. Không có header (test, công cụ dòng lệnh) thì bỏ qua bước này.
  const expectedUserId = req.get(EXPECTED_USER_HEADER);
  if (expectedUserId && expectedUserId !== user.id) {
    throw httpError(
      409,
      'SESSION_USER_CHANGED',
      'Trình duyệt này vừa đăng nhập tài khoản khác ở tab khác. Trang sẽ chuyển sang tài khoản đó.',
    );
  }
  req.sessionId = claims.sid;
  req.user = {
    id: user.id,
    username: user.username,
    role: user.role,
    clearance: user.clearance,
    setupDone: isSetupDone(user),
  };
  next();
});

/** Bắt buộc đã đăng nhập VÀ đã đổi mật khẩu tạm, đã bật 2FA. Dùng cho mọi API nghiệp vụ. */
export const requireAuth = (req, res, next) =>
  requireSession(req, res, err => {
    if (err) return next(err);
    if (!req.user.setupDone) {
      return next(
        httpError(
          403,
          'SETUP_REQUIRED',
          'Bạn cần hoàn tất thiết lập tài khoản (đổi mật khẩu tạm, bật xác thực 2 bước) trước khi dùng chức năng này.',
        ),
      );
    }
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
