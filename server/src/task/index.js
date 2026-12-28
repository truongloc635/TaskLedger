// Cửa ra của phần NHIỆM VỤ (nhiệm vụ, bài nộp, file đính kèm, nhật ký, chat) cho phần còn lại của
// server. Code bên ngoài task/ CHỈ import từ file này (giống identity/index.js).
//
// Đến GĐ2 tách task-service: router và WebSocket thành service riêng sau gateway; identityHooks
// (findOpenTasksAbove, disconnectUser) thành API nội bộ.

// Router gắn vào app.js
export { tasksRouter } from './present/http/taskRoutes.js';
export { attachmentsRouter } from './present/http/attachmentRoutes.js';
export { archiveRouter } from './present/http/archiveRoutes.js';
export { wsTicketRouter } from './present/http/wsTicketRoutes.js';
export { serverKeyRouter } from './present/http/serverKeyRoutes.js';
export { auditAdminRouter } from './present/http/auditAdminRoutes.js';
// A GĐ1 bản sao: trang quản trị bản sao IPFS và API cho node follower
export { replicaAdminRouter, replicaFollowerRouter } from './present/http/replicaRoutes.js';

// WebSocket chat (gắn vào server HTTPS ở index.js) và job báo quá hạn
export { attachWebSocket } from './present/ws/server.js';
export { startOverdueJob } from './present/jobs/overdue.js';
export { startReplicaJob } from './present/jobs/replicaJob.js';

// Use case cho script dòng lệnh (scripts/anchor.js) và test
export { auditService, overdueService, wsTicketService, serverSigner, replicaService } from './wiring.js';

// Cho phần identity (qua identity/infra/inprocess/taskContext.js): findOpenTasksAbove, disconnectUser
export { identityHooks } from './wiring.js';
// Cho phần ledger (qua ledger/infra/inprocess/taskLog.js): đầu chuỗi, hash một dòng, kiểm chuỗi (A GĐ3)
export { ledgerHooks } from './wiring.js';
export { chainAnchorSchema } from './present/http/schemas.js';

// GĐ2c: kiểm kết nối tới schema của task (trang kiểm tra cài đặt, log khởi động bản chạy chung)
export { ping as pingTaskDatabase } from './infra/mysql/db.js';
