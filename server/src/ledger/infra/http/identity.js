// requireAuth, requireRole khi chạy TÁCH service (GĐ2): hỏi identity-service qua API nội bộ.
import { config } from '../../../platform/config.js';
import { makeInternalClient } from '../../../platform/internalHttp.js';
import { makeRemoteAuth } from '../../../platform/remoteAuth.js';

export const { requireAuth, requireRole } = makeRemoteAuth(
  makeInternalClient('identity', config.services.identity.url),
);
