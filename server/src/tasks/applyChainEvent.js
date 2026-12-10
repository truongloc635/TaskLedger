// applyChainEvent: MÁY TRẠNG THÁI của nhiệm vụ (gói M05-R09). Đây là nơi DUY NHẤT đổi trạng thái.
//
// Ai gọi hàm này: gói M04, sau khi đã xác minh một giao dịch trên blockchain là thật, qua 2 đường:
//   - confirm-tx: trình duyệt ký giao dịch xong thì báo txHash về server;
//   - listener: server tự nghe sự kiện TaskEvent từ node (phòng khi người dùng đóng tab trước khi báo).
//
// Vì sao chỉ đổi trạng thái ở đây (BR-09: blockchain là nguồn sự thật): các API ở GĐ5 chỉ LƯU bản mã
// và trả tham số; trạng thái chỉ đổi khi giao dịch đã thật sự nằm trên chain. Nhờ vậy database luôn
// đi SAU blockchain một bước, không bao giờ đi trước. Database nói "Đã nộp" thì chắc chắn trên chain
// cũng đã nộp.
//
// event (do M04 truyền vào, lấy từ sự kiện TaskEvent của contract):
//   { txHash, taskId: số nhiệm vụ trên chain, action: 'Create' | 'Accept' | ..., actor: ví người ký,
//     dataHash, block: số block, at: thời điểm block (Date) }
//
// Kết quả trả về:
//   { applied: true,  status }             đã áp dụng, status là trạng thái mới
//   { applied: false, reason: 'DUPLICATE' } giao dịch này đã áp dụng trước đó, không làm gì thêm
// Sự kiện không hợp lệ thì ném lỗi 422 kèm mã lỗi cụ thể (M04 trả lỗi này cho trình duyệt).
import { TASK_STATUS } from '@taskledger/shared';
import { httpError } from '../auth/index.js';
import { withTransaction } from '../db/pool.js';
import { chainEventExists, insertChainEvent } from '../db/chainEvents.js';
import {
  lockTaskRow,
  findTaskForPolicy,
  markTaskAssigned,
  updateTaskStatus,
  markTaskHasFeedback,
  markTaskReworked,
  closeTask,
  markFeedbackConfirmed,
} from '../db/tasks.js';
import { markSubmissionConfirmed } from '../db/submissions.js';
import { integrations } from '../integrations/index.js';
import { isAllowedInStatus } from '../policy.js';

/**
 * Bảng chuyển trạng thái T1 đến T7, đọc theo cột:
 *   action trên chain -> hành động trong policy.js (để dùng CHUNG điều kiện "từ trạng thái nào")
 *                     -> trạng thái mới (null = không đổi trạng thái).
 * T1 (Create) không có trong policy vì lúc đó nhiệm vụ chưa tồn tại trên chain: xử lý riêng.
 */
export const CHAIN_TRANSITIONS = Object.freeze({
  Create: { policyAction: null, nextStatus: TASK_STATUS.ASSIGNED }, // T1
  Accept: { policyAction: 'accept', nextStatus: TASK_STATUS.IN_PROGRESS }, // T2
  Feedback: { policyAction: 'feedback', nextStatus: null }, // T3: không đổi trạng thái
  Submit: { policyAction: 'submit', nextStatus: TASK_STATUS.SUBMITTED }, // T4
  Rework: { policyAction: 'rework', nextStatus: TASK_STATUS.IN_PROGRESS }, // T5
  Complete: { policyAction: 'complete', nextStatus: TASK_STATUS.COMPLETED }, // T6
  Cancel: { policyAction: 'cancel', nextStatus: TASK_STATUS.CANCELLED }, // T7
});

const rejectEvent = (code, message) => httpError(422, code, message);

/** Trạng thái hiện tại có cho phép sự kiện này không. Dùng chung bảng của policy.js, không viết lại. */
export function isTransitionAllowed(task, action) {
  if (action === 'Create') return task.status === TASK_STATUS.PENDING_CHAIN;
  return isAllowedInStatus(task, CHAIN_TRANSITIONS[action].policyAction);
}

export async function applyChainEvent(task, event) {
  const transition = CHAIN_TRANSITIONS[event.action];
  if (!transition) throw rejectEvent('UNKNOWN_ACTION', 'Hành động trên blockchain không hợp lệ.');

  const result = await withTransaction(async connection => {
    // Bước 1: khóa dòng nhiệm vụ tới hết transaction (FOR UPDATE), giống khóa tài khoản ở M02.
    // confirm-tx và listener nhận CÙNG một sự kiện gần như cùng lúc: không khóa thì cả hai cùng đọc
    // "chưa áp dụng" rồi cùng áp dụng. Có khóa thì bên tới sau phải chờ bên tới trước xong hẳn.
    const lockedTask = await lockTaskRow(connection, task.id);
    if (!lockedTask) throw rejectEvent('TASK_NOT_FOUND', 'Không tìm thấy nhiệm vụ.');

    // Bước 2: giao dịch đã có biên nhận trong chain_events thì bỏ qua (idempotent). Kiểm SAU khi khóa,
    // nên bên tới sau chắc chắn thấy biên nhận của bên tới trước.
    if (await chainEventExists(connection, event.txHash)) {
      return { applied: false, reason: 'DUPLICATE' };
    }

    // Bước 3: sự kiện phải thuộc ĐÚNG nhiệm vụ này. T1 là lúc chain cấp số, các bước sau phải trùng số đó.
    if (event.action !== 'Create' && Number(event.taskId) !== Number(lockedTask.chain_task_id)) {
      throw rejectEvent('TASK_MISMATCH', 'Giao dịch không thuộc nhiệm vụ này.');
    }

    // Bước 4: chuyển trạng thái phải đúng bảng T1 đến T7. Ví dụ ASSIGNED -> COMPLETED bị từ chối
    // (tiêu chí nghiệm thu 4), nhiệm vụ đã kết thúc thì không mở lại được (BR-08).
    if (!isTransitionAllowed(lockedTask, event.action)) {
      throw rejectEvent(
        'INVALID_TRANSITION',
        `Không thể áp dụng ${event.action} khi nhiệm vụ đang ở trạng thái ${lockedTask.status}.`,
      );
    }

    // Bước 5: thay đổi riêng của từng hành động.
    await applyTransitionChanges(connection, lockedTask, event);

    // Bước 6: ghi biên nhận. Cùng transaction với bước 5: hoặc cả hai cùng được ghi, hoặc không gì cả.
    // Khóa chính tx_hash là lớp chặn cuối: lỡ có hai bản ghi cùng giao dịch thì INSERT thứ hai lỗi.
    await insertChainEvent(connection, {
      txHash: event.txHash,
      taskId: lockedTask.id,
      action: event.action,
      actorWallet: event.actor,
      dataHash: event.dataHash,
      blockNumber: event.block,
      blockTime: event.at,
    });

    return { applied: true, status: transition.nextStatus ?? lockedTask.status };
  });

  // Bước 7: báo realtime SAU KHI transaction đã ghi xong (commit). Báo trước khi ghi thì lỡ ghi lỗi,
  // người dùng đã thấy "Đã nộp" trên màn hình trong khi database vẫn là trạng thái cũ.
  // Báo lỗi (ví dụ WebSocket trục trặc) thì chỉ ghi log, không ném lỗi: trạng thái ĐÃ đổi thật trong
  // database và trên chain. Ném lỗi lúc này sẽ làm M04 báo "thất bại" cho trình duyệt, sai sự thật.
  if (result.applied) {
    try {
      await notifyParticipants(task.id, event.action, result.status);
    } catch (notifyError) {
      console.error('Không gửi được thông báo realtime cho nhiệm vụ', task.id, notifyError);
    }
  }
  return result;
}

/** Thay đổi trong database ứng với từng hành động (bảng T1 đến T7, cột "Hệ quả"). */
async function applyTransitionChanges(connection, lockedTask, event) {
  const taskId = lockedTask.id;

  switch (event.action) {
    case 'Create': {
      // Hash trên chain phải đúng hash server đã tự tính lúc tạo (GĐ2). Lệch nghĩa là ai đó ghi lên
      // chain một form khác với bản mã server đang lưu: không nhận.
      if (event.dataHash !== lockedTask.form_hash) {
        throw rejectEvent(
          'HASH_MISMATCH',
          'Dấu vân tay form giao trên blockchain không khớp dữ liệu đã lưu.',
        );
      }
      await markTaskAssigned(connection, { taskId, chainTaskId: Number(event.taskId) });
      return;
    }
    case 'Accept':
      await updateTaskStatus(connection, { taskId, status: TASK_STATUS.IN_PROGRESS });
      return;
    case 'Feedback':
      await markTaskHasFeedback(connection, taskId);
      await markFeedbackConfirmed(connection, { taskId, reasonHash: event.dataHash, txHash: event.txHash });
      return;
    case 'Submit':
      await updateTaskStatus(connection, { taskId, status: TASK_STATUS.SUBMITTED });
      await markSubmissionConfirmed(connection, {
        taskId,
        contentHash: event.dataHash,
        txHash: event.txHash,
      });
      return;
    case 'Rework':
      await markTaskReworked(connection, taskId);
      return;
    case 'Complete':
    case 'Cancel': {
      // Dấu vân tay chat ghi trên chain phải khớp với chat đang có trong database. Có khớp mới được
      // xóa chat: xóa rồi thì không còn gì để kiểm lại nữa (BR-06).
      const { chatDigest, chatCount } = await integrations.computeChatDigest(taskId);
      if (event.dataHash !== chatDigest) {
        throw rejectEvent(
          'CHAT_DIGEST_MISMATCH',
          'Dấu vân tay cuộc trò chuyện không khớp, chưa thể đóng nhiệm vụ.',
        );
      }
      await integrations.purgeChat(connection, taskId); // cùng transaction: đóng lỗi thì chat còn nguyên
      await closeTask(connection, {
        taskId,
        status: CHAIN_TRANSITIONS[event.action].nextStatus,
        chatDigest,
        chatCount,
      });
      return;
    }
  }
}

// Ai cần được báo khi có sự kiện, và loại thông báo (kind) đúng danh sách ở mục 9.3. Chỉ báo người
// còn lại trong cuộc, không báo người vừa tự làm. Accept (Nhận việc) không có kind riêng trong mục 9.3:
// Lãnh đạo thấy qua task.updated.
const NOTIFY_RULES = Object.freeze({
  Create: { kind: 'ASSIGNED', recipients: 'members' },
  Feedback: { kind: 'FEEDBACK', recipients: 'leader' },
  Submit: { kind: 'SUBMITTED', recipients: 'leader' },
  Rework: { kind: 'REWORK', recipients: 'members' },
  Complete: { kind: 'CLOSED', recipients: 'members' },
  Cancel: { kind: 'CLOSED', recipients: 'members' },
});

/**
 * Gửi realtime qua M08, đúng định dạng mục 9.3:
 *   task.updated { taskId, status, hasFeedback } tới mọi người đang mở phòng của nhiệm vụ;
 *   notify { kind, taskId } tới từng người cần báo, kể cả khi họ không mở nhiệm vụ.
 * Chỉ gửi mã nhiệm vụ và trạng thái: KHÔNG BAO GIỜ gửi nội dung (dù là bản mã), để thông báo có lọt ra
 * đâu cũng không mang theo gì bí mật.
 */
async function notifyParticipants(taskId, action, status) {
  const task = await findTaskForPolicy(taskId);
  await integrations.broadcastToTask(taskId, {
    type: 'task.updated',
    taskId,
    status,
    hasFeedback: Boolean(task.has_feedback), // cột BOOLEAN của MySQL trả về 0/1
  });

  const notifyRule = NOTIFY_RULES[action];
  if (!notifyRule) return;
  const recipientIds = notifyRule.recipients === 'leader' ? [task.leader_id] : task.memberIds;
  for (const recipientId of recipientIds) {
    await integrations.notifyUser(recipientId, { type: 'notify', kind: notifyRule.kind, taskId });
  }
}
