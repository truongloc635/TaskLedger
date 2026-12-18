// Adapter của port TaskLog khi chạy TÁCH service (GĐ2 microservice): gọi API nội bộ của task-service
// (bản chạy chung: infra/inprocess/taskLog.js).
import { config } from '../../../platform/config.js';
import { makeInternalClient } from '../../../platform/internalHttp.js';

const taskClient = makeInternalClient('task', config.services.task.url);

/** @type {import('../../application/port/ports.js').TaskLog} */
export const taskLog = {
  readChainHead: () => taskClient.get('/internal/ledger/chain-head'),
  findEntryHash: eventId => taskClient.get(`/internal/ledger/entry-hash/${Number(eventId)}`),
  verifyLog: () => taskClient.get('/internal/ledger/verify-log'),
};
