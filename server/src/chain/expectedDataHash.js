// dataHash mà một giao dịch PHẢI ghi lên chain, tính từ dữ liệu server đang lưu (bảng dataHash, mục 8).
//
// Dùng chung cho hai đường nhận sự kiện:
//   - confirm-tx (routes/chainTx.js): người gọi là người đã ký;
//   - listener (chain/listener.js): không có người gọi, người ký là `actor` trong sự kiện.
// Hai đường phải so CÙNG một quy tắc, nếu không thì một giao dịch bị confirm-tx từ chối vẫn lọt qua
// listener (hoặc ngược lại).
import { ZERO_HASH } from '@taskledger/shared';
import { findFeedbackReasonHashes } from '../db/tasks.js';
import { findSubmissionContentHashes } from '../db/submissions.js';

/**
 *   Create            formHash server đã tự tính lúc tạo nhiệm vụ;
 *   Accept            32 byte 0 (nhận việc không kèm dữ liệu);
 *   Feedback          một trong các reasonHash người ký đã gửi cho nhiệm vụ;
 *   Submit            một trong các hash bài nộp của nhiệm vụ;
 *   Rework            null: lý do làm lại không lưu ở bảng nào (M05 đăng thẳng vào chat), không có gì để so;
 *   Complete, Cancel  null ở đây: applyChainEvent tự tính chatDigest từ chat hiện có rồi so, ngay trong
 *                     transaction khóa nhiệm vụ (tính ở đây rồi mới khóa thì chat có thể đổi giữa chừng).
 * @param {object} task dòng tasks trong database
 * @param {string} action tên hành động trên chain
 * @param {string|null} signerUserId id tài khoản sở hữu ví đã ký (null nếu ví không thuộc ai)
 * @returns {Promise<string|string[]|null>} dạng giá trị mà verifier.isExpectedDataHash nhận
 */
export async function findExpectedDataHash(task, action, signerUserId) {
  switch (action) {
    case 'Create':
      return task.form_hash;
    case 'Accept':
      return ZERO_HASH;
    case 'Feedback':
      return signerUserId ? findFeedbackReasonHashes(task.id, signerUserId) : [];
    case 'Submit':
      return findSubmissionContentHashes(task.id);
    default:
      return null;
  }
}
