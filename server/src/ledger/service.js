// ledger-service khi chạy TÁCH (GĐ2 microservice): neo mốc chuỗi nhật ký lên chain Anvil.
import { makeServiceApp } from '../platform/serviceApp.js';
import { ledgerAdminRouter } from './index.js';

export function buildLedgerServiceApp() {
  return makeServiceApp({
    name: 'ledger',
    // ledger không có bảng MySQL nào; chain tắt cũng không coi là service hỏng (nhiệm vụ vẫn chạy).
    checkHealth: async () => ({ ok: true }),
    mountRoutes(app) {
      app.use('/api/v1/admin', ledgerAdminRouter);
    },
  });
}
