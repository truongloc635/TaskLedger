// Use case quản trị tài khoản (identity/application; M02-R11..R14, A GĐ10). Chỉ Quản trị viên gọi
// (present kiểm vai trò trước khi gọi vào đây).
//
// Mọi thay đổi ghi nhật ký (ADMIN_USER_CHANGED, ADMIN_UNLOCK). Cột target chỉ chứa
// "<id người bị sửa>:<các thao tác>", không chứa mật khẩu tạm.
import { randomUUID } from 'node:crypto';
import { ROLE, isUuidV4 } from '@taskledger/shared';
import { appError, ERROR_KIND } from '../../platform/errors.js';
import { planAccountChange } from '../domain/user.js';
import { generateTempPassword } from '../domain/tempPassword.js';

/**
 * @param {object} deps
 * @param {import('./port/ports.js').UserRepository} deps.users
 * @param {import('./port/ports.js').SessionStore} deps.sessions
 * @param {import('./port/ports.js').AccessLog} deps.accessLog
 * @param {import('./port/ports.js').PasswordHasher} deps.passwords
 * @param {import('./port/ports.js').TaskContext} deps.taskContext
 */
export function makeAdminService({ users, sessions, accessLog, passwords, taskContext }) {
  const actorOf = admin => ({ userId: admin.id, username: admin.username });

  /** Đọc tài khoản bị sửa. Id sai định dạng UUID thì báo không tìm thấy luôn, không truy vấn (mục 10.4). */
  async function loadUser(userId) {
    const user = isUuidV4(userId) ? await users.findAdminView(userId) : null;
    if (!user) throw appError(ERROR_KIND.NOT_FOUND, 'USER_NOT_FOUND', 'Không tìm thấy tài khoản.');
    return user;
  }

  return {
    listUsers: filter => users.listUsers(filter),

    /** Tạo tài khoản. Trả mật khẩu tạm ĐÚNG MỘT LẦN: database chỉ có hash, không lấy lại được. */
    async createUser({ username, displayName, role, clearance = null }, admin, client) {
      const id = randomUUID();
      const temporaryPassword = generateTempPassword(username);
      const created = await users.insertUser({
        id,
        username,
        displayName,
        passwordHash: await passwords.hashPassword(temporaryPassword),
        role,
        clearance: role === ROLE.ADMIN ? null : clearance,
      });
      if (!created) throw appError(ERROR_KIND.CONFLICT, 'USERNAME_TAKEN', 'Tên đăng nhập đã được dùng.');
      await accessLog.recordAccess(
        'ADMIN_USER_CHANGED',
        { ...actorOf(admin), targetId: `${id}:CREATE` },
        client,
      );
      return { user: await users.findAdminView(id), temporaryPassword };
    },

    /** Sửa vai trò, cấp mật, trạng thái (M02-R11, R12, R13). */
    async updateUser(userId, change, admin, client) {
      const current = await loadUser(userId);
      // Luật "được đổi thế nào" nằm ở domain; ở đây chỉ làm các bước có đọc ghi bên ngoài.
      const plan = planAccountChange(current, change, admin.id);

      // M02-R12: hạ cấp mật khi người này còn trong nhiệm vụ chưa đóng có cấp mật cao hơn → từ chối,
      // trả danh sách để Quản trị viên xử lý trước. Phải hỏi phần nhiệm vụ (qua port TaskContext).
      if (plan.isLoweringClearance) {
        const tasks = await taskContext.findOpenTasksAbove(current.id, plan.newLevel);
        if (tasks.length) {
          throw appError(
            ERROR_KIND.CONFLICT,
            'OPEN_TASKS_ABOVE_CLEARANCE',
            'Người này còn tham gia nhiệm vụ có cấp mật cao hơn.',
            { tasks },
          );
        }
      }

      if (plan.changedFields.length) {
        await users.updateRoleClearanceStatus(current.id, plan);
        // M02-R13: vô hiệu hóa → kết thúc mọi phiên và đóng kết nối chat ngay
        if (plan.isNewlyDisabled) await sessions.endAllSessions(current.id);
        // Đổi vai trò cũng đóng kết nối chat (M08 GĐ6): vai trò của một kết nối được đọc MỘT LẦN lúc bắt
        // tay. Không đóng thì người vừa bị bỏ quyền Quản trị viên vẫn nhận cảnh báo an ninh trên kết nối
        // cũ. Phiên đăng nhập vẫn giữ: giao diện tự xin vé mới và nối lại với vai trò mới.
        if (plan.isNewlyDisabled || plan.isRoleChanged) await taskContext.disconnectUser(current.id);
        await accessLog.recordAccess(
          'ADMIN_USER_CHANGED',
          { ...actorOf(admin), targetId: `${current.id}:${plan.changedFields.join(',')}` },
          client,
        );
      }
      return users.findAdminView(current.id);
    },

    /** Mở khóa: đưa các bộ đếm về 0, LOCKED trở về ACTIVE. */
    async unlockUser(userId, admin, client) {
      const user = await loadUser(userId);
      await users.unlockUser(user.id);
      await accessLog.recordAccess('ADMIN_UNLOCK', { ...actorOf(admin), targetId: user.id }, client);
      return users.findAdminView(user.id);
    },

    /** Mật khẩu tạm mới; không đụng tới 2FA và khóa mã hóa. */
    async resetPassword(userId, admin, client) {
      const user = await loadUser(userId);
      const temporaryPassword = generateTempPassword(user.username);
      await users.setTempPassword(user.id, await passwords.hashPassword(temporaryPassword));
      // Ai đang giữ phiên (có thể là kẻ đã lấy được mật khẩu cũ) đều phải đăng nhập lại
      await sessions.endAllSessions(user.id);
      await accessLog.recordAccess(
        'ADMIN_USER_CHANGED',
        { ...actorOf(admin), targetId: `${user.id}:RESET_PASSWORD` },
        client,
      );
      return { user: await users.findAdminView(user.id), temporaryPassword };
    },

    /**
     * Cấp lại khóa khi mất thiết bị (A GĐ10).
     *
     * Từ GĐ9 khóa bí mật chỉ nằm trên thiết bị đã tạo khóa, server không giữ. Mất thiết bị thì Quản trị
     * viên KHÔNG khôi phục được khóa cũ (không có gì để khôi phục), chỉ cho người dùng làm lại từ đầu:
     *   - Bỏ hai khóa công khai đang dùng (cất vào retired_user_keys để chữ ký cũ vẫn kiểm được).
     *   - Lần đăng nhập sau, người dùng tạo cặp khóa mới trên thiết bị đang cầm (bước 3 của SC03).
     *   - Nhiệm vụ cũ bọc cho khóa cũ thì không đọc được nữa; nhiệm vụ giao sau dùng khóa mới.
     * Kết thúc mọi phiên và kết nối chat: người đang giữ thiết bị bị mất (nếu còn phiên) phải đăng nhập
     * lại, không tiếp tục dùng khóa cũ đang mở trong tab.
     */
    async resetKeys(userId, admin, client) {
      const user = await loadUser(userId);
      if (!(await users.retireUserKeys(user.id, admin.id))) {
        throw appError(
          ERROR_KIND.CONFLICT,
          'KEYS_NOT_SET',
          'Tài khoản này chưa có khóa mã hóa, không có gì để cấp lại.',
        );
      }
      await sessions.endAllSessions(user.id);
      await taskContext.disconnectUser(user.id);
      await accessLog.recordAccess(
        'ADMIN_USER_CHANGED',
        { ...actorOf(admin), targetId: `${user.id}:RESET_KEYS` },
        client,
      );
      return users.findAdminView(user.id);
    },

    listAccessLogs: filter => accessLog.listAccessLogs(filter),
  };
}
