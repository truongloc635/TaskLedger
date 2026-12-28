// Adapter sang phần IDENTITY khi chạy TÁCH service (GĐ2 microservice): cùng các hàm như
// infra/inprocess/identity.js, nhưng gọi API nội bộ của identity-service qua HTTP. Lớp application và
// present không biết mình đang dùng bản nào (xem infra/identity.js chọn bản theo TASKLEDGER_MODE).
//
// JSON không có Map, Date: identity-service trả mảng cặp và chuỗi ISO, ở đây đổi ngược lại đúng kiểu
// mà bản inprocess trả, để domain (signingKeyAt so retiredAt với createdAt) chạy y như cũ.
import { config } from '../../../platform/config.js';
import { makeInternalClient } from '../../../platform/internalHttp.js';
import { makeRemoteAuth } from '../../../platform/remoteAuth.js';

const identityClient = makeInternalClient('identity', config.services.identity.url);

export const { requireAuth, requireRole } = makeRemoteAuth(identityClient);

const encoded = userId => encodeURIComponent(userId);

/** @type {import('../../application/port/ports.js').UserDirectory} */
export const userDirectory = {
  findTaskMemberCandidate: userId => identityClient.get(`/internal/directory/candidate/${encoded(userId)}`),
  findAccessProfile: userId => identityClient.get(`/internal/directory/profile/${encoded(userId)}`),
  findKeys: userId => identityClient.get(`/internal/directory/keys/${encoded(userId)}`),
  async findDisplayNames(userIds) {
    return new Map(await identityClient.post('/internal/directory/display-names', { userIds: [...userIds] }));
  },
  async findSigningKeyHistory(userIds) {
    const historyPairs = await identityClient.post('/internal/directory/signing-keys', {
      userIds: [...userIds],
    });
    return new Map(
      historyPairs.map(([userId, history]) => [
        userId,
        {
          current: history.current,
          retired: history.retired.map(retiredKey => ({
            ...retiredKey,
            retiredAt: new Date(retiredKey.retiredAt),
          })),
        },
      ]),
    );
  },
  findReplicaProfiles: userIds =>
    identityClient.post('/internal/directory/replica-profiles', { userIds: [...userIds] }),
  async findSigningPublicKey(userId) {
    const keys = await userDirectory.findKeys(userId);
    return keys?.signing_public_key ?? null;
  },
};

/** @type {import('../../application/port/ports.js').AccessLog} */
export const accessLog = {
  recordAccess: (event, who, client) =>
    identityClient.post('/internal/access-log', {
      event,
      who,
      client: { ip: client?.ip, userAgent: client?.userAgent },
    }),
};
