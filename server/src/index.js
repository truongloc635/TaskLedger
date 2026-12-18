// Khởi động server HTTPS (REST + WebSocket cùng cổng).
import https from 'node:https';
import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import { app } from './app.js';
import { config } from './platform/config.js';
import { attachWebSocket, startOverdueJob, pingTaskDatabase } from './task/index.js';
import { pingIdentityDatabase } from './identity/index.js';
import { startAnchorJob } from './ledger/index.js';

if (!existsSync(config.certFile) || !existsSync(config.keyFile)) {
  console.error('Chưa có chứng chỉ HTTPS. Chạy: npm run certs');
  process.exit(1);
}
mkdirSync(config.uploadDir, { recursive: true });

const server = https.createServer(
  { cert: readFileSync(config.certFile), key: readFileSync(config.keyFile) },
  app,
);
attachWebSocket(server);

server.listen(config.port, async () => {
  const db = (await pingIdentityDatabase()) && (await pingTaskDatabase());
  console.log(`Server chạy tại https://localhost:${config.port}`);
  console.log(
    `  MySQL: ${db ? 'OK' : 'LỖI (npm run db:up, kiểm tra MYSQL_IDENTITY_PASSWORD, MYSQL_TASK_PASSWORD, npm run db:password)'}`,
  );
  console.log(`  Chế độ demo: ${config.demoMode ? 'BẬT' : 'tắt'}`);
  startOverdueJob(); // M05: báo nhiệm vụ quá hạn mỗi 5 phút
  // A GĐ3: neo đầu chuỗi nhật ký lên chain định kỳ (chain tắt thì chỉ ghi log, server vẫn chạy)
  const minutes = config.ledger.anchorIntervalMinutes;
  startAnchorJob(minutes);
  console.log(
    `  Neo lên chain: ${minutes > 0 ? `mỗi ${minutes} phút` : 'tắt (chỉ neo bằng nút)'} tại ${config.ledger.rpcUrl}`,
  );
});
