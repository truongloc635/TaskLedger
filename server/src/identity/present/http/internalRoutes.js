// API NỘI BỘ của identity-service (GĐ2 microservice): những gì phần khác cần hỏi identity, trước đây là
// gọi hàm qua identity/index.js. Chỉ gắn khi chạy tách service, sau requireInternalToken (platform/
// internalHttp.js); trình duyệt không gọi được (gateway không chuyển /internal).
//
//   POST /internal/authenticate                  ai đang gọi (cho requireAuth của task, ledger)
//   GET  /internal/directory/candidate/:userId   findTaskMemberCandidate
//   GET  /internal/directory/profile/:userId     findAccessProfile
//   GET  /internal/directory/keys/:userId        findKeys
//   POST /internal/directory/display-names       findDisplayNames      { userIds }
//   POST /internal/directory/signing-keys        findSigningKeyHistory { userIds }
//   POST /internal/directory/replica-profiles    findReplicaProfiles   { userIds } (A GĐ2 bản sao)
//   POST /internal/access-log                    recordAccess          { event, who, client }
//
// Quy ước: mọi phản hồi là { result }. Map đổi thành mảng cặp [khóa, giá trị], Date thành chuỗi ISO
// (JSON không có Map, Date); adapter bên gọi đổi ngược lại (task/infra/http/identity.js).
import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../../platform/http.js';
import { requireInternalToken } from '../../../platform/internalHttp.js';
import { directoryService, accessLog } from '../../wiring.js';
import { ACCESS_COOKIE } from './cookies.js';
import { resolveSessionUser, setupRequiredError } from './middleware.js';

export const internalRouter = Router();
internalRouter.use(requireInternalToken);

const authenticateSchema = z
  .object({
    cookieHeader: z.string().max(8192).optional(),
    expectedUserId: z.string().max(64).optional(),
    requireSetup: z.boolean(),
  })
  .strict();
const userIdsSchema = z.object({ userIds: z.array(z.string().max(64)).max(1000) }).strict();
const accessLogSchema = z
  .object({
    event: z.string().max(64),
    who: z.record(z.unknown()),
    client: z.object({ ip: z.string().optional(), userAgent: z.string().optional() }),
  })
  .strict();

/** Lấy một cookie từ header Cookie thô mà gateway chuyển tới (không cần cookie-parser cho một giá trị). */
function readCookie(cookieHeader = '', name) {
  for (const part of cookieHeader.split(';')) {
    const separatorIndex = part.indexOf('=');
    if (separatorIndex > 0 && part.slice(0, separatorIndex).trim() === name) {
      return decodeURIComponent(part.slice(separatorIndex + 1).trim());
    }
  }
  return undefined;
}

internalRouter.post(
  '/authenticate',
  asyncHandler(async (req, res) => {
    const { cookieHeader, expectedUserId, requireSetup } = authenticateSchema.parse(req.body);
    const { user, sessionId } = await resolveSessionUser(
      readCookie(cookieHeader, ACCESS_COOKIE),
      expectedUserId,
    );
    if (requireSetup && !user.setupDone) throw setupRequiredError();
    res.json({ result: { user, sessionId } });
  }),
);

internalRouter.get(
  '/directory/candidate/:userId',
  asyncHandler(async (req, res) => {
    res.json({ result: await directoryService.findTaskMemberCandidate(req.params.userId) });
  }),
);

internalRouter.get(
  '/directory/profile/:userId',
  asyncHandler(async (req, res) => {
    res.json({ result: await directoryService.findAccessProfile(req.params.userId) });
  }),
);

internalRouter.get(
  '/directory/keys/:userId',
  asyncHandler(async (req, res) => {
    res.json({ result: await directoryService.findKeys(req.params.userId) });
  }),
);

internalRouter.post(
  '/directory/display-names',
  asyncHandler(async (req, res) => {
    const { userIds } = userIdsSchema.parse(req.body);
    res.json({ result: [...(await directoryService.findDisplayNames(userIds))] });
  }),
);

// Date đi qua JSON thành chuỗi ISO, đúng dạng bản sao dùng (task đổi Date thành ISO trước khi đóng gói)
internalRouter.post(
  '/directory/replica-profiles',
  asyncHandler(async (req, res) => {
    const { userIds } = userIdsSchema.parse(req.body);
    res.json({ result: await directoryService.findReplicaProfiles(userIds) });
  }),
);

internalRouter.post(
  '/directory/signing-keys',
  asyncHandler(async (req, res) => {
    const { userIds } = userIdsSchema.parse(req.body);
    const historyByUser = await directoryService.findSigningKeyHistory(userIds);
    const historyPairs = [...historyByUser].map(([userId, history]) => [
      userId,
      {
        current: history.current,
        retired: history.retired.map(retiredKey => ({
          signingPublicKey: retiredKey.signingPublicKey,
          retiredAt: new Date(retiredKey.retiredAt).toISOString(),
        })),
      },
    ]);
    res.json({ result: historyPairs });
  }),
);

internalRouter.post(
  '/access-log',
  asyncHandler(async (req, res) => {
    const { event, who, client } = accessLogSchema.parse(req.body);
    await accessLog.recordAccess(event, who, client);
    res.json({ result: null });
  }),
);
