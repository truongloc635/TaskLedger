// API NỘI BỘ của task-service (GĐ2 microservice): những gì phần khác cần hỏi phần nhiệm vụ, trước đây
// là identityHooks và ledgerHooks trong task/index.js. Chỉ gắn khi chạy tách service, sau
// requireInternalToken; trình duyệt không gọi được (gateway không chuyển /internal).
//
//   Cho identity-service:
//     GET  /internal/identity/open-tasks-above?userId=&level=   findOpenTasksAbove (chặn hạ cấp mật)
//     POST /internal/identity/disconnect-user   { userId }      đóng kết nối chat của người đó
//   Cho ledger-service (chỉ số dòng và hash, không có nội dung nhiệm vụ):
//     GET  /internal/ledger/chain-head
//     GET  /internal/ledger/entry-hash/:eventId
//     GET  /internal/ledger/verify-log
//
// Mọi phản hồi là { result }.
import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../../platform/http.js';
import { requireInternalToken } from '../../../platform/internalHttp.js';
import { identityHooks, ledgerHooks } from '../../wiring.js';

export const internalRouter = Router();
internalRouter.use(requireInternalToken);

const openTasksQuerySchema = z.object({
  userId: z.string().max(64),
  level: z.coerce.number().int().min(0).max(9),
});
const userIdSchema = z.object({ userId: z.string().max(64) }).strict();

internalRouter.get(
  '/identity/open-tasks-above',
  asyncHandler(async (req, res) => {
    const { userId, level } = openTasksQuerySchema.parse(req.query);
    res.json({ result: await identityHooks.findOpenTasksAbove(userId, level) });
  }),
);

internalRouter.post(
  '/identity/disconnect-user',
  asyncHandler(async (req, res) => {
    const { userId } = userIdSchema.parse(req.body);
    identityHooks.disconnectUser(userId);
    res.json({ result: null });
  }),
);

internalRouter.get(
  '/ledger/chain-head',
  asyncHandler(async (req, res) => {
    res.json({ result: await ledgerHooks.readChainHead() });
  }),
);

internalRouter.get(
  '/ledger/entry-hash/:eventId',
  asyncHandler(async (req, res) => {
    const eventId = z.coerce.number().int().min(1).parse(req.params.eventId);
    res.json({ result: await ledgerHooks.findEntryHash(eventId) });
  }),
);

internalRouter.get(
  '/ledger/verify-log',
  asyncHandler(async (req, res) => {
    res.json({ result: await ledgerHooks.verifyLog() });
  }),
);
