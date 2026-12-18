// Adapter sang phần NHIỆM VỤ: cài port TaskLog bằng ledgerHooks của task/index.js (A GĐ3).
// "inprocess": phần nhiệm vụ chạy chung process nên chỉ cần gọi hàm. GĐ2 tách service thì file này
// được thay bằng bản gọi API nội bộ của task-service, code nghiệp vụ của ledger không đổi.
//
// Chiều phụ thuộc: ledger hỏi task, task KHÔNG biết gì về ledger (nhật ký vẫn ghi bình thường khi
// chain tắt). Vì chỉ một chiều nên import tĩnh được, không bị vòng import như identity ↔ task.
import { ledgerHooks } from '../../../task/index.js';

/** @type {import('../../application/port/ports.js').TaskLog} */
export const taskLog = {
  readChainHead: () => ledgerHooks.readChainHead(),
  findEntryHash: eventId => ledgerHooks.findEntryHash(eventId),
  verifyLog: () => ledgerHooks.verifyLog(),
};
