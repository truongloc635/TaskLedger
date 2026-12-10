// Khởi động server HTTPS (REST + WebSocket cùng cổng).
import https from 'node:https';
import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import { app } from './app.js';
import { config } from './config.js';
import { ping } from './db/pool.js';
import { chainStatus } from './chain/provider.js';
import { attachWebSocket } from './ws/server.js';
import { startOverdueJob } from './jobs/overdue.js';
import { startPendingChainCleanupJob } from './jobs/pendingChainCleanup.js';
import { createListener } from './chain/listener.js';
import { reconcileWithChain } from './chain/reconcile.js';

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
  const [db, chain] = await Promise.all([ping(), chainStatus()]);
  console.log(`Server chạy tại https://localhost:${config.port}`);
  console.log(`  MySQL: ${db ? 'OK' : 'LỖI (npm run db:up, kiểm tra MYSQL_PASSWORD, npm run db:password)'}`);
  console.log(`  Blockchain: ${chain.node ? 'OK, block ' + chain.block : 'LỖI (npm run chain)'}`);
  console.log(`  Contract: ${chain.contract ? chain.address : 'chưa deploy (npm run deploy)'}`);
  console.log(`  Chế độ demo: ${config.demoMode ? 'BẬT' : 'tắt'}`);
  startOverdueJob(); // M05: báo nhiệm vụ quá hạn mỗi 5 phút
  startPendingChainCleanupJob(); // M04: xóa nhiệm vụ PENDING_CHAIN quá 15 phút, mỗi phút một lần

  // M04: đối soát với chain (R07) rồi mới nghe sự kiện mới (R06). Đối soát TRƯỚC để database đã
  // đúng khi listener chạy; listener nghe từ block SAU block reconcile đã đọc, không sót, không trùng.
  // Chưa có node hay contract thì bỏ qua; server vẫn chạy phần không cần chain.
  if (db && chain.node && chain.contract) {
    try {
      const reconcileResult = await reconcileWithChain();
      console.log(
        `  Đối soát blockchain: áp dụng ${reconcileResult.appliedEvents} sự kiện bỏ lỡ, ` +
          `sửa ${reconcileResult.fixedTasks} nhiệm vụ, ${reconcileResult.fixedMembers} ví`,
      );
      createListener({ startBlock: reconcileResult.lastBlock }).start();
      console.log('  Listener sự kiện TaskEvent: đang chạy');
    } catch (reconcileError) {
      console.error('  Đối soát blockchain LỖI, listener chưa chạy:', reconcileError.message);
    }
  }
});
