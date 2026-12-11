// Các API nhiệm vụ liên quan blockchain (gói M04), gắn dưới /api/v1/tasks:
//   POST /tasks/:id/confirm-tx     xác nhận giao dịch vừa ký (M04-R05)
//   GET  /tasks/:id/chain-history  lịch sử sự kiện trên chain kèm tên người (M04-R09)
//
// ---------- confirm-tx { txHash, action }: trình duyệt báo "tôi vừa ký xong giao dịch" ----------
//
// Đây là bước 4, 5 của "luồng một hành động có ghi blockchain" (mục 8):
//   trình duyệt ký giao dịch bằng ví của người dùng → gửi txHash về đây → server tự đọc receipt từ node, so với
//   dữ liệu ĐANG LƯU trong database → đúng thì applyChainEvent (M05) đổi trạng thái.
//
// Điểm mấu chốt: giá trị kỳ vọng (expected) lấy từ DATABASE, không lấy từ body. Body chỉ có txHash và
// tên hành động. Nếu cho trình duyệt gửi luôn "dataHash kỳ vọng" thì kẻ gian gửi đúng hash của giao
// dịch giả là qua, việc so sánh mất hết ý nghĩa.
import { Router } from 'express';
import { z } from 'zod';
import { CHAIN_ACTIONS } from '@taskledger/shared';
import { asyncHandler, httpError } from '../auth/index.js';
import { verifyTx, decodeTaskEvent } from '../chain/verifier.js';
import { contract, deployBlock } from '../chain/provider.js';
import { findDisplayNameByWallet } from '../db/users.js';
import { findExpectedDataHash } from '../chain/expectedDataHash.js';
import { applyChainEvent } from '../tasks/applyChainEvent.js';
import { loadVisibleTask } from '../tasks/access.js';

export const taskChainRouter = Router();

const confirmTxSchema = z
  .object({
    txHash: z.string().regex(/^0x[0-9a-fA-F]{64}$/, 'Mã giao dịch không hợp lệ.'),
    action: z.enum(CHAIN_ACTIONS),
  })
  .strict();

taskChainRouter.post(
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
      // Giá trị kỳ vọng lấy từ database (chain/expectedDataHash.js), không bao giờ từ body.
      dataHash: await findExpectedDataHash(task, action, req.user.id),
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

// ---------- GET /tasks/:id/chain-history: lịch sử sự kiện trên chain (M04-R09, US-21) ----------
//
// Đọc THẲNG từ node, không đọc bảng chain_events trong database. Trang này để người dùng kiểm chứng
// "trên blockchain đã xảy ra những gì". Đọc từ database thì ai sửa được database là sửa được lịch sử
// hiển thị, mất ý nghĩa kiểm chứng. (Trình duyệt còn có thể tự đọc node qua ethers để khỏi tin cả server.)
//
// Quyền như GET /tasks/:id: ai xem được nhiệm vụ thì xem được lịch sử. Lịch sử chỉ có hash và ví, không
// có nội dung mật.
taskChainRouter.get(
  '/:id/chain-history',
  asyncHandler(async (req, res) => {
    const task = await loadVisibleTask(req.user, req.params.id);
    // Chưa được chain xác nhận (PENDING_CHAIN) thì chưa có sự kiện nào.
    if (task.chain_task_id === null) return res.json({ items: [] });
    if (!contract)
      throw httpError(503, 'CHAIN_UNAVAILABLE', 'Chưa kết nối được blockchain, vui lòng thử lại sau.');

    // taskId là tham số `indexed` của sự kiện nên node lọc sẵn theo số nhiệm vụ, không phải đọc hết.
    let eventLogs;
    try {
      eventLogs = await contract.queryFilter(
        contract.filters.TaskEvent(task.chain_task_id),
        deployBlock,
        'latest',
      );
    } catch {
      throw httpError(503, 'CHAIN_UNAVAILABLE', 'Không đọc được blockchain, vui lòng thử lại sau.');
    }

    // Mỗi ví chỉ tra tên một lần (một nhiệm vụ có nhiều sự kiện của cùng một người).
    const displayNameByWallet = new Map();
    const items = [];
    for (const eventLog of eventLogs) {
      const chainEvent = decodeTaskEvent(eventLog, {
        txHash: eventLog.transactionHash,
        blockNumber: eventLog.blockNumber,
      });
      if (!displayNameByWallet.has(chainEvent.actor)) {
        displayNameByWallet.set(chainEvent.actor, await findDisplayNameByWallet(chainEvent.actor));
      }
      items.push({
        action: chainEvent.action,
        actorWallet: chainEvent.actor,
        // null: ví không thuộc tài khoản nào (đã đổi ví, hoặc tài khoản đã bị xóa). Vẫn hiện ví.
        actorName: displayNameByWallet.get(chainEvent.actor),
        block: chainEvent.block,
        at: chainEvent.at.toISOString(),
        txHash: chainEvent.txHash,
        dataHash: chainEvent.dataHash,
      });
    }
    res.json({ items });
  }),
);
