// POST /tasks/:id/confirm-tx { txHash, action }: trình duyệt báo "tôi vừa ký xong giao dịch" (M04-R05).
//
// Đây là bước 4, 5 của "luồng một hành động có ghi blockchain" (mục 8):
//   trình duyệt ký giao dịch qua MetaMask → gửi txHash về đây → server tự đọc receipt từ node, so với
//   dữ liệu ĐANG LƯU trong database → đúng thì applyChainEvent (M05) đổi trạng thái.
//
// Điểm mấu chốt: giá trị kỳ vọng (expected) lấy từ DATABASE, không lấy từ body. Body chỉ có txHash và
// tên hành động. Nếu cho trình duyệt gửi luôn "dataHash kỳ vọng" thì kẻ gian gửi đúng hash của giao
// dịch giả là qua, việc so sánh mất hết ý nghĩa.
import { Router } from 'express';
import { z } from 'zod';
import { CHAIN_ACTIONS, ZERO_HASH } from '@taskledger/shared';
import { asyncHandler, httpError } from '../auth/index.js';
import { findFeedbackReasonHashes } from '../db/tasks.js';
import { findSubmissionContentHashes } from '../db/submissions.js';
import { verifyTx } from '../chain/verifier.js';
import { applyChainEvent } from '../tasks/applyChainEvent.js';
import { loadVisibleTask } from '../tasks/access.js';

export const chainTxRouter = Router();

const confirmTxSchema = z
  .object({
    txHash: z.string().regex(/^0x[0-9a-fA-F]{64}$/, 'Mã giao dịch không hợp lệ.'),
    action: z.enum(CHAIN_ACTIONS),
  })
  .strict();

/**
 * dataHash mà giao dịch PHẢI ghi lên chain, tính từ dữ liệu server đang lưu (bảng dataHash ở mục 8).
 *   Create            formHash server đã tự tính lúc tạo nhiệm vụ;
 *   Accept            32 byte 0 (nhận việc không kèm dữ liệu);
 *   Feedback          một trong các reasonHash người này đã gửi cho nhiệm vụ;
 *   Submit            một trong các hash bài nộp của nhiệm vụ;
 *   Rework            null: lý do làm lại không lưu ở bảng nào (M05 đăng thẳng vào chat), không có gì để so;
 *   Complete, Cancel  null ở đây: applyChainEvent tự tính chatDigest từ chat hiện có rồi so, ngay trong
 *                     transaction khóa nhiệm vụ (tính ở đây rồi mới khóa thì chat có thể đổi giữa chừng).
 */
async function findExpectedDataHash(task, action, user) {
  switch (action) {
    case 'Create':
      return task.form_hash;
    case 'Accept':
      return ZERO_HASH;
    case 'Feedback':
      return findFeedbackReasonHashes(task.id, user.id);
    case 'Submit':
      return findSubmissionContentHashes(task.id);
    default:
      return null;
  }
}

chainTxRouter.post(
  '/:id/confirm-tx',
  asyncHandler(async (req, res) => {
    const { txHash, action } = confirmTxSchema.parse(req.body);
    // Chỉ người XEM được nhiệm vụ mới xác nhận được (người ngoài nhận 404 như mọi API nhiệm vụ).
    // Không kiểm "đúng vai, đúng trạng thái" ở đây: contract đã kiểm khi giao dịch chạy, verifyTx kiểm
    // actor là ví của người gọi, applyChainEvent kiểm bảng chuyển trạng thái. Kiểm thêm lần nữa ở đây
    // chỉ làm sai khi listener đã áp dụng trước (trạng thái đã đổi rồi).
    const task = await loadVisibleTask(req.user, req.params.id);
    if (!req.user.wallet) {
      throw httpError(400, 'WALLET_REQUIRED', 'Bạn cần liên kết ví trước khi thao tác trên nhiệm vụ.');
    }

    const chainEvent = await verifyTx(txHash, {
      action,
      actor: req.user.wallet,
      // Create: chain cấp số ngay trong giao dịch này nên chưa có gì để so.
      taskId: action === 'Create' ? null : task.chain_task_id,
      dataHash: await findExpectedDataHash(task, action, req.user),
    });

    // applyChainEvent ném 422 kèm mã cụ thể nếu sai bảng chuyển trạng thái hay sai chatDigest; lỗi đó
    // đi thẳng về trình duyệt. Listener nhận cùng sự kiện thì một trong hai bên nhận DUPLICATE.
    const applyResult = await applyChainEvent(task, chainEvent);
    res.json({
      applied: applyResult.applied,
      status: applyResult.status ?? null,
      duplicate: applyResult.reason === 'DUPLICATE',
      chainTaskId: chainEvent.taskId,
    });
  }),
);
