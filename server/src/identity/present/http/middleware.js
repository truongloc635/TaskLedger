// Middleware xác thực và phân quyền cho mọi route (identity/present; M02-R07, M02-R09).
//
//   import { requireAuth, requireRole } from '../identity/index.js';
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
import { httpError, asyncHandler } from '../../../platform/http.js';
import { isSetupDone } from '../../domain/user.js';
import { authService, accessLog } from '../../wiring.js';
import { clientOf } from './client.js';

export { csrf } from '../../../platform/csrf.js';

/**
 * Ghi nhật ký truy cập từ một route (dùng chung cho mọi phần, M02-R14):
 *   await logAccess('TASK_OPENED', { userId: req.user.id, username: req.user.username, targetId: task.id }, req);
 * Ghi ĐỒNG BỘ: await trước khi trả response.
 */
export const logAccess = (event, who, req) => accessLog.recordAccess(event, who, clientOf(req));

/** Header client gửi: id người dùng mà tab đang hiển thị (xem requireSession). */
export const EXPECTED_USER_HEADER = 'x-taskledger-user';

/**
 * Bắt buộc có phiên hợp lệ. Đọc lại user từ DB và kiểm phiên (sid) còn sống ở mỗi request, nên
 * khi đăng xuất, thu hồi phiên, Quản trị viên vô hiệu hóa tài khoản hay đổi vai trò, cấp mật thì
 * có tác dụng ngay, không phải chờ access token 15 phút hết hạn.
 */
export const requireSession = asyncHandler(async (req, _res, next) => {
  const { user, sessionId } = await resolveSessionUser(
    req.cookies?.[ACCESS_COOKIE],
    req.get(EXPECTED_USER_HEADER),
  );
  req.sessionId = sessionId;
  req.user = user;
  next();
});

/**
 * Ai đang gọi: kiểm token, đọc lại user, kiểm phiên còn sống, kiểm tab có đang hiện đúng người không.
 * Tách thành hàm riêng (GĐ2) để API nội bộ POST /internal/authenticate dùng chung: khi chạy tách
 * service, task-service và ledger-service hỏi identity-service qua API đó thay vì tự kiểm.
 * @returns {Promise<{ user: { id, username, role, clearance, setupDone }, sessionId: string }>}
 */
export async function resolveSessionUser(accessToken, expectedUserId) {
  // Kiểm token, đọc lại user, kiểm phiên còn sống: việc của application (authService.authenticate)
  const { user, sessionId } = await authService.authenticate(accessToken);
  // Cookie phiên dùng chung cho MỌI tab của một trình duyệt. Tab 1 đang hiện Lãnh đạo, tab 2 đăng
  // nhập Nhân viên thì cookie bị ghi đè: request của tab 1 mang danh Nhân viên mà giao diện không
  // biết, nên bị 403 "không có quyền" hoặc tải nhầm danh sách của người khác. Client gửi kèm id người
  // dùng mà tab đang hiển thị; khác chủ cookie thì từ chối bằng mã riêng (409, không phải 401/403) để
  // client biết là "trình duyệt đã đổi tài khoản" và chuyển tab sang đúng người, không làm gì dưới
  // danh nghĩa người khác. Không có header (test, công cụ dòng lệnh) thì bỏ qua bước này.
  if (expectedUserId && expectedUserId !== user.id) {
    throw httpError(
      409,
      'SESSION_USER_CHANGED',
      'Trình duyệt này vừa đăng nhập tài khoản khác ở tab khác. Trang sẽ chuyển sang tài khoản đó.',
    );
  }
  return {
    sessionId,
    user: {
      id: user.id,
      username: user.username,
      role: user.role,
      clearance: user.clearance,
      setupDone: isSetupDone(user),
    },
  };
}

/** Lỗi khi tài khoản chưa xong thiết lập mà gọi API nghiệp vụ (dùng chung cho requireAuth và API nội bộ). */
export const setupRequiredError = () =>
  httpError(
    403,
    'SETUP_REQUIRED',
    'Bạn cần hoàn tất thiết lập tài khoản (đổi mật khẩu tạm, bật xác thực 2 bước) trước khi dùng chức năng này.',
  );

/** Bắt buộc đã đăng nhập VÀ đã đổi mật khẩu tạm, đã bật 2FA. Dùng cho mọi API nghiệp vụ. */
export const requireAuth = (req, res, next) =>
  requireSession(req, res, err => {
    if (err) return next(err);
    if (!req.user.setupDone) return next(setupRequiredError());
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
