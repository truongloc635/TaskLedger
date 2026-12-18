// Chọn adapter sang phần identity theo cách chạy (GĐ2 microservice):
//   monolith  -> infra/inprocess/identity.js (gọi hàm, identity chạy chung tiến trình)
//   services  -> infra/http/identity.js      (gọi API nội bộ của identity-service)
// Mọi chỗ khác trong task/ import từ file này, nên đổi cách chạy không phải sửa route hay use case.
// import() động: chạy tách thì tiến trình task KHÔNG nạp code của identity chút nào.
import { config } from '../../platform/config.js';

const adapter =
  config.mode === 'services' ? await import('./http/identity.js') : await import('./inprocess/identity.js');

export const { requireAuth, requireRole, userDirectory, accessLog } = adapter;
