// Cửa ra của phần identity (tài khoản, phiên, phân quyền) cho phần còn lại của server.
//
// Code bên ngoài identity/ CHỈ import từ file này, không import thẳng vào domain, application, infra
// hay present bên trong. Như vậy:
//   - Đọc file này là biết identity cung cấp những gì cho bên ngoài.
//   - Đến GĐ2 tách identity-service: những gì ở đây là danh sách việc phải đưa thành API (middleware
//     thành gateway, directory thành API nội bộ). Code bên ngoài chỉ phải đổi đúng những chỗ đã liệt kê.

// Router gắn vào app.js
export { authRouter } from './present/http/authRoutes.js';
export { meRouter } from './present/http/meRoutes.js';
export { usersRouter } from './present/http/usersRoutes.js';
export { adminUsersRouter } from './present/http/adminUsersRoutes.js';

// Middleware cho route của phần khác: ai đang gọi, có quyền không, ghi nhật ký truy cập, chống CSRF
export {
  requireSession,
  requireAuth,
  requireRole,
  logAccess,
  csrf,
  EXPECTED_USER_HEADER,
} from './present/http/middleware.js';

// Danh bạ người dùng cho phần nhiệm vụ: findTaskMemberCandidate, findKeys, listStaffForAssignment
export { directoryService } from './wiring.js';

// Ghi nhật ký truy cập cho phần nhiệm vụ (TASK_OPENED, SUBMISSION_OPENED): recordAccess(event, who, client)
export { accessLog } from './wiring.js';

// GĐ2c: kiểm kết nối tới schema của identity (trang kiểm tra cài đặt, log khởi động bản chạy chung)
export { ping as pingIdentityDatabase } from './infra/mysql/db.js';
