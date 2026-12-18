// Router /api/v1/admin/ledger: Quản trị viên neo mốc chuỗi nhật ký lên chain và kiểm với chain (A GĐ3).
// Chỉ ADMIN. Như trang "Toàn vẹn nhật ký", chỉ có số dòng và hash, không có nội dung nhiệm vụ nào.
//
//   GET   /ledger          trạng thái chain (contract, ví, block) và 20 mốc mới nhất
//   POST  /ledger/anchor   neo ngay đầu chuỗi hiện tại (nếu có dòng mới)
//   GET   /ledger/verify   so mọi mốc trên chain với database
//
// Chain tắt: 503 LEDGER_UNAVAILABLE. Kiểm xong mà không khớp vẫn trả 200 với ok: false (phép kiểm đã
// chạy xong, kết quả là "không khớp"), giống /task-events/verify.
import { Router } from 'express';
import { ROLE } from '@taskledger/shared';
import { requireAuth, requireRole } from '../../infra/inprocess/identity.js';
import { asyncHandler } from '../../../platform/http.js';
import { ledgerService } from '../../wiring.js';

export const ledgerAdminRouter = Router();
ledgerAdminRouter.use(requireAuth, requireRole(ROLE.ADMIN));

ledgerAdminRouter.get(
  '/ledger',
  asyncHandler(async (req, res) => {
    res.json(await ledgerService.getOverview());
  }),
);

ledgerAdminRouter.post(
  '/ledger/anchor',
  asyncHandler(async (req, res) => {
    res.json(await ledgerService.anchorNow());
  }),
);

ledgerAdminRouter.get(
  '/ledger/verify',
  asyncHandler(async (req, res) => {
    res.json(await ledgerService.verifyAgainstChain());
  }),
);
