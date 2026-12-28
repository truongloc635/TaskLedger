// Router BẢN SAO IPFS (A GĐ1 bản sao). Hai router vì hai loại người gọi khác nhau:
//
// replicaAdminRouter, gắn ở /api/v1/admin, chỉ ADMIN:
//   GET   /replica           tình trạng node IPFS, 20 gói mới nhất, số dòng chưa đóng gói, chu kỳ tự đóng gói
//   POST  /replica/publish   đóng gói ngay các dòng nhật ký mới (nếu có)
//
// replicaFollowerRouter, gắn ở /api/v1/replica, cho node follower (scripts/replica-follow.mjs):
//   GET   /head              gói mới nhất: seq, cid, dòng cuối, mã node IPFS của server
//   Follower không có tài khoản (nó là một cái máy, không phải người), nên dùng khóa riêng
//   REPLICA_FOLLOWER_TOKEN gửi trong header Authorization: Bearer <khóa>. Trống thì API tắt (404).
//   Chỉ trả CID, không trả nội dung: nội dung follower tự kéo qua mạng IPFS riêng, và IPFS tự kiểm nội
//   dung khớp CID.
//
// Như trang "Toàn vẹn nhật ký": chỉ có số dòng, hash, CID; không có nội dung nhiệm vụ nào (R-ACL-06).
// IPFS tắt: đóng gói báo 503 REPLICA_UNAVAILABLE, nhiệm vụ vẫn chạy bình thường.
import { timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import { ROLE } from '@taskledger/shared';
import { requireAuth, requireRole } from '../../infra/identity.js';
import { asyncHandler, httpError } from '../../../platform/http.js';
import { config } from '../../../platform/config.js';
import { replicaService } from '../../wiring.js';

export const replicaAdminRouter = Router();
replicaAdminRouter.use('/replica', requireAuth, requireRole(ROLE.ADMIN));

replicaAdminRouter.get(
  '/replica',
  asyncHandler(async (req, res) => {
    res.json({ ...(await replicaService.getStatus()), intervalMinutes: config.replica.intervalMinutes });
  }),
);

replicaAdminRouter.post(
  '/replica/publish',
  asyncHandler(async (req, res) => {
    res.json(await replicaService.publishNow());
  }),
);

/** So khóa follower gửi lên với khóa trong .env, thời gian so không phụ thuộc vị trí ký tự sai. */
function isFollowerToken(headerValue) {
  const expected = Buffer.from(config.replica.followerToken);
  const received = Buffer.from(String(headerValue ?? '').replace(/^Bearer\s+/i, ''));
  return expected.length > 0 && expected.length === received.length && timingSafeEqual(expected, received);
}

export const replicaFollowerRouter = Router();

replicaFollowerRouter.get(
  '/head',
  asyncHandler(async (req, res) => {
    // Chưa đặt khóa: coi như không có API này (không để lộ là có mà bị khóa)
    if (!config.replica.followerToken) throw httpError(404, 'NOT_FOUND', 'Không tìm thấy.');
    if (!isFollowerToken(req.get('authorization'))) {
      throw httpError(401, 'REPLICA_TOKEN_INVALID', 'Khóa follower không đúng.');
    }
    res.json(await replicaService.getHead());
  }),
);
