// Router /api/v1/admin/task-events: Quản trị viên kiểm nhật ký NHIỆM VỤ (A GĐ5, GĐ7). Chỉ ADMIN.
//
//   GET   /task-events/verify          kiểm toàn bộ chuỗi hash của nhật ký nhiệm vụ (A GĐ5)
//   GET   /task-events/anchor          xuất mốc neo của đầu chuỗi, có chữ ký server (A GĐ7)
//   POST  /task-events/anchor/verify   nạp lại một mốc neo cũ để so với dữ liệu hiện tại (A GĐ7)
//
// Tách khỏi routes/admin.js cũ ở GĐ1b microservice: quản trị TÀI KHOẢN thuộc phần identity
// (identity/present/http/adminUsersRoutes.js), còn nhật ký nhiệm vụ thuộc phần nhiệm vụ. GĐ1c sẽ
// chuyển file này vào task/present.
import { Router } from 'express';
import { ROLE } from '@taskledger/shared';
import { requireAuth, requireRole } from '../identity/index.js';
import { asyncHandler } from '../platform/http.js';
import { verifyTaskEventLog } from '../db/taskEvents.js';
import { chainAnchorSchema, createChainAnchor, verifyChainAnchor } from '../audit/anchors.js';

export const auditAdminRouter = Router();
auditAdminRouter.use(requireAuth, requireRole(ROLE.ADMIN));

// ---------- Kiểm chuỗi hash của nhật ký nhiệm vụ (A GĐ5) ----------
//
// Vì sao giao cho Quản trị viên: đây là việc giám sát hệ thống, không phải nghiệp vụ. Kết quả chỉ có
// số dòng, hash và id dòng bị đứt; không có nội dung hay tên nhiệm vụ nào, nên không trái R-ACL-06
// (Quản trị viên không được xem nhiệm vụ).
//
// Trả 200 kể cả khi chuỗi đứt: phép kiểm đã CHẠY XONG, kết quả là "đứt" (ok: false). Mã lỗi HTTP
// dành cho trường hợp không kiểm được (database tắt...).
auditAdminRouter.get(
  '/task-events/verify',
  asyncHandler(async (req, res) => {
    res.json(await verifyTaskEventLog());
  }),
);

// ---------- Mốc neo của chuỗi nhật ký (A GĐ7) ----------
//
// Xuất: Quản trị viên tải file về rồi cất NGOÀI máy chủ. Cũng như phép kiểm chuỗi, mốc neo chỉ có số
// dòng và hash, không có nội dung nhiệm vụ nào.
auditAdminRouter.get(
  '/task-events/anchor',
  asyncHandler(async (req, res) => {
    res.json(await createChainAnchor());
  }),
);

// Kiểm: trả 200 kể cả khi không khớp (phép kiểm đã chạy xong, kết quả là ok: false). File sai định
// dạng thì 400 như mọi body sai khác.
auditAdminRouter.post(
  '/task-events/anchor/verify',
  asyncHandler(async (req, res) => {
    res.json(await verifyChainAnchor(chainAnchorSchema.parse(req.body)));
  }),
);
