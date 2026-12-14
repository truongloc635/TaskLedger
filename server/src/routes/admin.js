// Router /api/v1/admin: quản trị tài khoản và xem nhật ký truy cập (M02-R11..R14). Chỉ ADMIN.
//
//   GET   /users                       danh sách, lọc q/role/status, 50 dòng mỗi trang
//   POST  /users                       tạo tài khoản → mật khẩu tạm (trả đúng một lần)
//   PATCH /users/:id                   role, clearance, status (ACTIVE/DISABLED)
//   POST  /users/:id/unlock            mở khóa, đưa các bộ đếm về 0
//   POST  /users/:id/reset-password    mật khẩu tạm mới; không đụng tới 2FA và khóa mã hóa
//   POST  /users/:id/reset-keys        cấp lại khóa khi mất thiết bị: bỏ khóa đang dùng (A GĐ10)
//   GET   /access-logs                 lọc userId, event, from, to; 50 dòng mỗi trang
//   GET   /task-events/verify          kiểm toàn bộ chuỗi hash của nhật ký nhiệm vụ (A GĐ5)
//   GET   /task-events/anchor          xuất mốc neo của đầu chuỗi, có chữ ký server (A GĐ7)
//   POST  /task-events/anchor/verify   nạp lại một mốc neo cũ để so với dữ liệu hiện tại (A GĐ7)
//
// Mọi thay đổi ghi nhật ký (ADMIN_USER_CHANGED, ADMIN_UNLOCK). Cột target chỉ chứa
// "<id người bị sửa>:<các thao tác>", không chứa mật khẩu tạm.
import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { ROLE, isUuidV4 } from '@taskledger/shared';
import { requireAuth, requireRole, logAccess } from '../auth/index.js';
import { asyncHandler, httpError } from '../platform/http.js';
import { hashPassword, generateTempPassword } from '../auth/password.js';
import { endAllSessions } from '../auth/session.js';
import {
  createUserSchema,
  patchUserSchema,
  listUsersQuery,
  accessLogsQuery,
  checkRoleClearance,
} from '../auth/schemas.js';
import {
  ADMIN_PAGE_SIZE,
  listUsers,
  findAdminView,
  insertUser,
  updateRoleClearanceStatus,
  unlockUser,
  setTempPassword,
  retireUserKeys,
  toAdminUser,
} from '../db/users.js';
import { LOG_PAGE_SIZE, listAccessLogs } from '../db/accessLogs.js';
import { verifyTaskEventLog } from '../db/taskEvents.js';
import { chainAnchorSchema, createChainAnchor, verifyChainAnchor } from '../audit/anchors.js';
import { integrations } from '../integrations/index.js';

export const adminRouter = Router();
adminRouter.use(requireAuth, requireRole(ROLE.ADMIN));

const actor = req => ({ userId: req.user.id, username: req.user.username });

/** Đọc :id. Sai định dạng UUID thì trả 404 luôn, không truy vấn (mục 10.4). */
async function loadUser(req) {
  const user = isUuidV4(req.params.id) && (await findAdminView(req.params.id));
  if (!user) throw httpError(404, 'USER_NOT_FOUND', 'Không tìm thấy tài khoản.');
  return user;
}

// ---------- Danh sách, tạo ----------

adminRouter.get(
  '/users',
  asyncHandler(async (req, res) => {
    const filter = listUsersQuery.parse(req.query);
    const { items, total } = await listUsers(filter);
    res.json({ items: items.map(toAdminUser), total, page: filter.page, pageSize: ADMIN_PAGE_SIZE });
  }),
);

adminRouter.post(
  '/users',
  asyncHandler(async (req, res) => {
    const { username, displayName, role, clearance = null } = createUserSchema.parse(req.body);
    const id = randomUUID();
    const temporaryPassword = generateTempPassword(username);
    const created = await insertUser({
      id,
      username,
      displayName,
      passwordHash: await hashPassword(temporaryPassword),
      role,
      clearance: role === ROLE.ADMIN ? null : clearance,
    });
    if (!created) throw httpError(409, 'USERNAME_TAKEN', 'Tên đăng nhập đã được dùng.');
    await logAccess('ADMIN_USER_CHANGED', { ...actor(req), targetId: `${id}:CREATE` }, req);
    // Mật khẩu tạm chỉ xuất hiện trong response này: DB chỉ có hash, không API nào trả lại được.
    res.status(201).json({ user: toAdminUser(await findAdminView(id)), temporaryPassword });
  }),
);

// ---------- Sửa vai trò, cấp mật, trạng thái ----------

adminRouter.patch(
  '/users/:id',
  asyncHandler(async (req, res) => {
    const body = patchUserSchema.parse(req.body);
    const user = await loadUser(req);

    // Không tự hạ quyền hay tự vô hiệu hóa: tránh hệ thống mất Quản trị viên cuối cùng
    if (user.id === req.user.id && (body.role !== undefined || body.status !== undefined)) {
      throw httpError(409, 'CANNOT_CHANGE_SELF', 'Không thể tự đổi vai trò hoặc trạng thái của chính mình.');
    }
    if (user.status === 'LOCKED' && body.status === 'ACTIVE') {
      throw httpError(409, 'USE_UNLOCK', 'Tài khoản đang bị khóa. Hãy dùng chức năng mở khóa.');
    }

    const role = body.role ?? user.role;
    // Chuyển sang ADMIN thì bỏ cấp mật; từ ADMIN sang vai trò khác thì phải gửi cấp mật mới
    // body.clearance === null là "bỏ cấp mật": chỉ hợp lệ với ADMIN, để checkRoleClearance báo lỗi
    const clearance =
      role === ROLE.ADMIN || body.clearance === null
        ? (body.clearance ?? null)
        : (body.clearance ?? user.clearance);
    const issues = [];
    checkRoleClearance(role, clearance, { addIssue: i => issues.push(i.message) });
    if (issues.length) throw httpError(400, 'VALIDATION', issues[0]);
    const status = body.status ?? user.status;

    // M02-R12: hạ cấp mật (Quản trị viên coi như cấp 0) khi người này còn trong nhiệm vụ chưa đóng
    // có cấp mật cao hơn → từ chối, trả danh sách để Quản trị viên xử lý trước.
    const oldLevel = user.role === ROLE.ADMIN ? 0 : user.clearance;
    const newLevel = role === ROLE.ADMIN ? 0 : clearance;
    if (newLevel < oldLevel) {
      const tasks = await integrations.findOpenTasksAbove(user.id, newLevel);
      if (tasks.length) {
        throw httpError(
          409,
          'OPEN_TASKS_ABOVE_CLEARANCE',
          'Người này còn tham gia nhiệm vụ có cấp mật cao hơn.',
          {
            tasks,
          },
        );
      }
    }

    const changed = [
      role !== user.role && 'ROLE',
      clearance !== user.clearance && 'CLEARANCE',
      status !== user.status && 'STATUS',
    ].filter(Boolean);
    if (changed.length) {
      await updateRoleClearanceStatus(user.id, { role, clearance, status });
      // M02-R13: vô hiệu hóa → kết thúc mọi phiên và đóng kết nối chat ngay
      const isNewlyDisabled = status === 'DISABLED' && user.status !== 'DISABLED';
      if (isNewlyDisabled) await endAllSessions(user.id);
      // Đổi vai trò cũng đóng kết nối chat (M08 GĐ6): vai trò của một kết nối được đọc MỘT LẦN lúc bắt
      // tay. Không đóng thì người vừa bị bỏ quyền Quản trị viên vẫn nhận cảnh báo an ninh trên kết nối
      // cũ. Phiên đăng nhập vẫn giữ: giao diện tự xin vé mới và nối lại với vai trò mới.
      if (isNewlyDisabled || role !== user.role) await integrations.disconnectUser(user.id);
      await logAccess(
        'ADMIN_USER_CHANGED',
        { ...actor(req), targetId: `${user.id}:${changed.join(',')}` },
        req,
      );
    }
    res.json({ user: toAdminUser(await findAdminView(user.id)) });
  }),
);

// ---------- Mở khóa, đặt lại mật khẩu ----------

adminRouter.post(
  '/users/:id/unlock',
  asyncHandler(async (req, res) => {
    const user = await loadUser(req);
    await unlockUser(user.id);
    await logAccess('ADMIN_UNLOCK', { ...actor(req), targetId: user.id }, req);
    res.json({ user: toAdminUser(await findAdminView(user.id)) });
  }),
);

adminRouter.post(
  '/users/:id/reset-password',
  asyncHandler(async (req, res) => {
    const user = await loadUser(req);
    const temporaryPassword = generateTempPassword(user.username);
    await setTempPassword(user.id, await hashPassword(temporaryPassword));
    // Ai đang giữ phiên (có thể là kẻ đã lấy được mật khẩu cũ) đều phải đăng nhập lại
    await endAllSessions(user.id);
    await logAccess('ADMIN_USER_CHANGED', { ...actor(req), targetId: `${user.id}:RESET_PASSWORD` }, req);
    res.json({ user: toAdminUser(await findAdminView(user.id)), temporaryPassword });
  }),
);

// ---------- Cấp lại khóa khi mất thiết bị (A GĐ10) ----------
//
// Từ GĐ9 khóa bí mật chỉ nằm trên thiết bị đã tạo khóa, server không giữ. Mất thiết bị thì Quản trị
// viên KHÔNG khôi phục được khóa cũ (không có gì để khôi phục), chỉ cho người dùng làm lại từ đầu:
//   - Bỏ hai khóa công khai đang dùng (cất vào retired_user_keys để chữ ký cũ vẫn kiểm được).
//   - Lần đăng nhập sau, người dùng tạo cặp khóa mới trên thiết bị đang cầm (bước 3 của SC03).
//   - Nhiệm vụ cũ bọc cho khóa cũ thì không đọc được nữa; nhiệm vụ giao sau dùng khóa mới.
// Kết thúc mọi phiên và kết nối chat: người đang giữ thiết bị bị mất (nếu còn phiên) phải đăng nhập
// lại, không tiếp tục dùng khóa cũ đang mở trong tab.
// Quản trị viên không đọc được gì mới nhờ thao tác này: khóa mới do người dùng tự sinh trên máy họ.
adminRouter.post(
  '/users/:id/reset-keys',
  asyncHandler(async (req, res) => {
    const user = await loadUser(req);
    if (!(await retireUserKeys(user.id, req.user.id))) {
      throw httpError(409, 'KEYS_NOT_SET', 'Tài khoản này chưa có khóa mã hóa, không có gì để cấp lại.');
    }
    await endAllSessions(user.id);
    await integrations.disconnectUser(user.id);
    await logAccess('ADMIN_USER_CHANGED', { ...actor(req), targetId: `${user.id}:RESET_KEYS` }, req);
    res.json({ user: toAdminUser(await findAdminView(user.id)) });
  }),
);

// ---------- Nhật ký truy cập (chỉ đọc) ----------

adminRouter.get(
  '/access-logs',
  asyncHandler(async (req, res) => {
    const filter = accessLogsQuery.parse(req.query);
    const { items, total } = await listAccessLogs(filter);
    res.json({ items, total, page: filter.page, pageSize: LOG_PAGE_SIZE });
  }),
);

// ---------- Kiểm chuỗi hash của nhật ký nhiệm vụ (A GĐ5) ----------
//
// Vì sao giao cho Quản trị viên: đây là việc giám sát hệ thống, không phải nghiệp vụ. Kết quả chỉ có
// số dòng, hash và id dòng bị đứt; không có nội dung hay tên nhiệm vụ nào, nên không trái R-ACL-06
// (Quản trị viên không được xem nhiệm vụ).
//
// Trả 200 kể cả khi chuỗi đứt: phép kiểm đã CHẠY XONG, kết quả là "đứt" (ok: false). Mã lỗi HTTP
// dành cho trường hợp không kiểm được (database tắt...).
adminRouter.get(
  '/task-events/verify',
  asyncHandler(async (req, res) => {
    res.json(await verifyTaskEventLog());
  }),
);

// ---------- Mốc neo của chuỗi nhật ký (A GĐ7) ----------
//
// Xuất: Quản trị viên tải file về rồi cất NGOÀI máy chủ. Cũng như phép kiểm chuỗi, mốc neo chỉ có số
// dòng và hash, không có nội dung nhiệm vụ nào.
adminRouter.get(
  '/task-events/anchor',
  asyncHandler(async (req, res) => {
    res.json(await createChainAnchor());
  }),
);

// Kiểm: trả 200 kể cả khi không khớp (phép kiểm đã chạy xong, kết quả là ok: false). File sai định
// dạng thì 400 như mọi body sai khác.
adminRouter.post(
  '/task-events/anchor/verify',
  asyncHandler(async (req, res) => {
    res.json(await verifyChainAnchor(chainAnchorSchema.parse(req.body)));
  }),
);
