// Chọn adapter của port TaskContext theo cách chạy (GĐ2 microservice):
//   monolith  -> infra/inprocess/taskContext.js (gọi hàm của phần nhiệm vụ)
//   services  -> infra/http/taskContext.js      (gọi API nội bộ của task-service)
import { config } from '../../platform/config.js';

const adapter =
  config.mode === 'services'
    ? await import('./http/taskContext.js')
    : await import('./inprocess/taskContext.js');

export const { taskContext } = adapter;
