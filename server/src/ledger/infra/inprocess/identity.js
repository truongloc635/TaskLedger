// Adapter sang phần IDENTITY: ledger chỉ cần middleware HTTP (ai đang gọi, có phải Quản trị viên không).
// GĐ2 việc này do gateway lo.
export { requireAuth, requireRole } from '../../../identity/index.js';
