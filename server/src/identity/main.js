// Khởi động identity-service (GĐ2 microservice): npm run start:identity -w server.
// Đặt TASKLEDGER_MODE trước khi nạp code (config đọc biến này lúc nạp), nên các module nạp bằng import().
process.env.TASKLEDGER_MODE = 'services';
const { config } = await import('../platform/config.js');
const { listenService } = await import('../platform/serviceApp.js');
const { buildIdentityServiceApp } = await import('./service.js');

listenService('identity', buildIdentityServiceApp(), config.services.identity.port);
