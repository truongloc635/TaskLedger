// Cửa ra của phần LEDGER (A GĐ3 microservice): neo mốc chuỗi nhật ký lên chain Anvil. Code bên ngoài
// ledger/ CHỈ import từ file này. GĐ2: thành ledger-service riêng sau gateway.
export { ledgerAdminRouter } from './present/http/ledgerAdminRoutes.js';
export { startAnchorJob } from './present/jobs/anchorJob.js';
// Use case cho test
export { ledgerService } from './wiring.js';
