// requireAuth, requireRole cho service KHÔNG phải identity khi chạy tách (GĐ2 microservice).
//
// Lúc chạy chung một tiến trình, task và ledger lấy thẳng requireAuth của identity. Chạy tách thì
// chúng không có bảng users, không có khóa JWT, nên hỏi identity-service: "cookie này là của ai, còn
// phiên không, đã xong thiết lập chưa?" qua POST /internal/authenticate. Gửi nguyên header Cookie và
// X-TaskLedger-User: identity tự đọc cookie, service gọi không cần biết tên cookie hay cách kiểm.
//
// Vì sao mỗi service tự hỏi, không để gateway hỏi rồi gắn danh tính vào header: gateway giữ thật mỏng
// (chuyển tiếp, TLS, header bảo mật), và service không phải tin một header mà ai đó trên máy có thể
// tự đặt. Đổi lại mỗi request tốn thêm một lời gọi nội bộ trên 127.0.0.1 (khoảng 1 ms).
import { asyncHandler, httpError } from './http.js';

const EXPECTED_USER_HEADER = 'x-taskledger-user';

/** @param {ReturnType<import('./internalHttp.js').makeInternalClient>} identityClient */
export function makeRemoteAuth(identityClient) {
  const requireAuth = asyncHandler(async (req, _res, next) => {
    const { user, sessionId } = await identityClient.post('/internal/authenticate', {
      cookieHeader: req.get('cookie'),
      expectedUserId: req.get(EXPECTED_USER_HEADER),
      requireSetup: true,
    });
    req.user = user;
    req.sessionId = sessionId;
    next();
  });

  /** Giống requireRole của identity: chỉ cho các vai trò được liệt kê, đặt sau requireAuth. */
  const requireRole =
    (...roles) =>
    (req, _res, next) => {
      if (!req.user) return next(httpError(401, 'UNAUTHENTICATED', 'Bạn chưa đăng nhập.'));
      if (!roles.includes(req.user.role)) {
        return next(httpError(403, 'FORBIDDEN', 'Bạn không có quyền thực hiện thao tác này.'));
      }
      next();
    };

  return { requireAuth, requireRole };
}
