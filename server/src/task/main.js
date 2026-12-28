// Khởi động task-service (GĐ2 microservice): npm run start:task -w server.
process.env.TASKLEDGER_MODE = 'services';
const { mkdirSync } = await import('node:fs');
const { config } = await import('../platform/config.js');
const { listenService } = await import('../platform/serviceApp.js');
const { buildTaskServiceApp } = await import('./service.js');
const { attachWebSocket, startOverdueJob, startReplicaJob } = await import('./index.js');

mkdirSync(config.uploadDir, { recursive: true });
// WebSocket chat gắn vào chính server HTTP của task-service; gateway chuyển tiếp kết nối /ws tới đây.
const server = listenService('task', buildTaskServiceApp(), config.services.task.port, () => {
  startOverdueJob();
  startReplicaJob(); // A GĐ1 bản sao: đóng gói nhật ký lên IPFS (IPFS tắt thì chỉ ghi log)
});
attachWebSocket(server);
