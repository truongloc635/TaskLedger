// Router /api/v1/admin: quản trị tài khoản và xem nhật ký truy cập (identity/present; M02-R11..R14).
// Chỉ ADMIN.
//
//   GET   /users                       danh sách, lọc q/role/status, 50 dòng mỗi trang
//   POST  /users                       tạo tài khoản → mật khẩu tạm (trả đúng một lần)
//   PATCH /users/:id                   role, clearance, status (ACTIVE/DISABLED)
//   POST  /users/:id/unlock            mở khóa, đưa các bộ đếm về 0
//   POST  /users/:id/reset-password    mật khẩu tạm mới; không đụng tới 2FA và khóa mã hóa
//   POST  /users/:id/reset-keys        cấp lại khóa khi mất thiết bị: bỏ khóa đang dùng (A GĐ10)
//   GET   /access-logs                 lọc userId, event, from, to; 50 dòng mỗi trang
//
// Các endpoint /admin/task-events/... thuộc phần nhiệm vụ: xem routes/auditAdmin.js.
// Use case ở application/adminService.js; luật "được sửa thế nào" ở domain/user.js.
import { Router } from 'express';
import { ROLE } from '@taskledger/shared';
import { asyncHandler } from '../../../platform/http.js';
import { adminService } from '../../wiring.js';
import { ADMIN_PAGE_SIZE } from '../../infra/mysql/userRepository.js';
import { LOG_PAGE_SIZE } from '../../infra/mysql/accessLogRepository.js';
import { requireAuth, requireRole } from './middleware.js';
import { createUserSchema, patchUserSchema, listUsersQuery, accessLogsQuery } from './schemas.js';
import { clientOf } from './client.js';
import { toAdminUser } from './userViews.js';

export const adminUsersRouter = Router();
adminUsersRouter.use(requireAuth, requireRole(ROLE.ADMIN));

// ---------- Danh sách, tạo ----------

adminUsersRouter.get(
  '/users',
  asyncHandler(async (req, res) => {
    const filter = listUsersQuery.parse(req.query);
    const { items, total } = await adminService.listUsers(filter);
    res.json({ items: items.map(toAdminUser), total, page: filter.page, pageSize: ADMIN_PAGE_SIZE });
  }),
);

adminUsersRouter.post(
  '/users',
  asyncHandler(async (req, res) => {
    const input = createUserSchema.parse(req.body);
    const { user, temporaryPassword } = await adminService.createUser(input, req.user, clientOf(req));
    // Mật khẩu tạm chỉ xuất hiện trong response này: DB chỉ có hash, không API nào trả lại được.
    res.status(201).json({ user: toAdminUser(user), temporaryPassword });
  }),
);

// ---------- Sửa vai trò, cấp mật, trạng thái ----------

adminUsersRouter.patch(
  '/users/:id',
  asyncHandler(async (req, res) => {
    const change = patchUserSchema.parse(req.body);
    const user = await adminService.updateUser(req.params.id, change, req.user, clientOf(req));
    res.json({ user: toAdminUser(user) });
  }),
);

// ---------- Mở khóa, đặt lại mật khẩu, cấp lại khóa ----------

adminUsersRouter.post(
  '/users/:id/unlock',
  asyncHandler(async (req, res) => {
    const user = await adminService.unlockUser(req.params.id, req.user, clientOf(req));
    res.json({ user: toAdminUser(user) });
  }),
);

adminUsersRouter.post(
  '/users/:id/reset-password',
  asyncHandler(async (req, res) => {
    const { user, temporaryPassword } = await adminService.resetPassword(
      req.params.id,
      req.user,
      clientOf(req),
    );
    res.json({ user: toAdminUser(user), temporaryPassword });
  }),
);

adminUsersRouter.post(
  '/users/:id/reset-keys',
  asyncHandler(async (req, res) => {
    const user = await adminService.resetKeys(req.params.id, req.user, clientOf(req));
    res.json({ user: toAdminUser(user) });
  }),
);

// ---------- Nhật ký truy cập (chỉ đọc) ----------

adminUsersRouter.get(
  '/access-logs',
  asyncHandler(async (req, res) => {
    const filter = accessLogsQuery.parse(req.query);
    const { items, total } = await adminService.listAccessLogs(filter);
    res.json({ items, total, page: filter.page, pageSize: LOG_PAGE_SIZE });
  }),
);
