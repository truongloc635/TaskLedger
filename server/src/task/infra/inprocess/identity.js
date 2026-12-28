// Adapter sang phần IDENTITY (tài khoản, phiên, phân quyền): chỗ DUY NHẤT trong task/ được import
// identity/ (ESLint cho phép riêng thư mục infra/inprocess).
//
// Phần nhiệm vụ cần identity ba việc:
//   1. Middleware HTTP: ai đang gọi (requireAuth), có đúng vai trò không (requireRole).
//   2. Danh bạ (port UserDirectory): ai đủ điều kiện làm thành viên, khóa công khai, khóa ký của ai.
//   3. Ghi nhật ký truy cập (port AccessLog): TASK_OPENED, SUBMISSION_OPENED.
//
// "inprocess": identity đang chạy CHUNG process nên chỉ cần gọi hàm. Đến GĐ2 tách service, file này
// được thay bằng bản gọi HTTP sang identity-service (middleware thì gateway lo).
import {
  requireAuth,
  requireRole,
  directoryService,
  accessLog as identityAccessLog,
} from '../../../identity/index.js';

export { requireAuth, requireRole };

/** @type {import('../../application/port/ports.js').UserDirectory} */
export const userDirectory = {
  findTaskMemberCandidate: userId => directoryService.findTaskMemberCandidate(userId),
  findAccessProfile: userId => directoryService.findAccessProfile(userId),
  findKeys: userId => directoryService.findKeys(userId),
  findDisplayNames: userIds => directoryService.findDisplayNames(userIds),
  findSigningKeyHistory: userIds => directoryService.findSigningKeyHistory(userIds),
  findReplicaProfiles: userIds => directoryService.findReplicaProfiles(userIds),
  /** Khóa ký công khai hiện tại, hoặc null nếu tài khoản chưa có (tạo khóa trước GĐ6). */
  async findSigningPublicKey(userId) {
    const keys = await directoryService.findKeys(userId);
    return keys?.signing_public_key ?? null;
  },
};

/** @type {import('../../application/port/ports.js').AccessLog} */
export const accessLog = {
  recordAccess: (event, who, client) => identityAccessLog.recordAccess(event, who, client),
};
