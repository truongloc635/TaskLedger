// Khởi động ledger-service (GĐ2 microservice): npm run start:ledger -w server.
process.env.TASKLEDGER_MODE = 'services';
const { config } = await import('../platform/config.js');
const { listenService } = await import('../platform/serviceApp.js');
const { buildLedgerServiceApp } = await import('./service.js');
const { startAnchorJob } = await import('./index.js');

listenService('ledger', buildLedgerServiceApp(), config.services.ledger.port, () => {
  const minutes = config.ledger.anchorIntervalMinutes;
  startAnchorJob(minutes);
  console.log(
    `[ledger-service] neo lên chain ${minutes > 0 ? `mỗi ${minutes} phút` : 'chỉ bằng nút'} tại ${config.ledger.rpcUrl}`,
  );
});
