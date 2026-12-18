// Adapter của port TaskContext khi chạy TÁCH service (GĐ2 microservice): gọi API nội bộ của
// task-service thay vì gọi hàm (bản chạy chung: infra/inprocess/taskContext.js).
import { config } from '../../../platform/config.js';
import { makeInternalClient } from '../../../platform/internalHttp.js';

const taskClient = makeInternalClient('task', config.services.task.url);

/** @type {import('../../application/port/ports.js').TaskContext} */
export const taskContext = {
  findOpenTasksAbove: (userId, level) =>
    taskClient.get(
      `/internal/identity/open-tasks-above?userId=${encodeURIComponent(userId)}&level=${encodeURIComponent(level)}`,
    ),
  async disconnectUser(userId) {
    await taskClient.post('/internal/identity/disconnect-user', { userId });
  },
};
