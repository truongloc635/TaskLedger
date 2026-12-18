// Chọn adapter sang phần khác theo cách chạy (GĐ2 microservice):
//   monolith  -> infra/inprocess/* (gọi hàm, các phần chạy chung tiến trình)
//   services  -> infra/http/*      (gọi API nội bộ của task-service, identity-service)
import { config } from '../../platform/config.js';

const isServices = config.mode === 'services';
const taskLogAdapter = isServices
  ? await import('./http/taskLog.js')
  : await import('./inprocess/taskLog.js');
const identityAdapter = isServices
  ? await import('./http/identity.js')
  : await import('./inprocess/identity.js');

export const { taskLog } = taskLogAdapter;
export const { requireAuth, requireRole } = identityAdapter;
