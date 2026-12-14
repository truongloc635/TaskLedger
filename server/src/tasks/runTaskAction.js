// runTaskAction: MÁY TRẠNG THÁI của nhiệm vụ (bản tập trung). Đây là nơi DUY NHẤT đổi trạng thái.
//
// So với bản phi tập trung cũ:
//   Cũ: trình duyệt ký giao dịch blockchain -> chờ đào block -> báo txHash -> server đọc lại chain
//       -> applyChainEvent mới đổi trạng thái. 4 bước, cần ví, cần node.
//   Mới: trình duyệt gọi API -> server kiểm quyền và trạng thái -> trong MỘT transaction: ghi dữ liệu
//       của hành động, đổi trạng thái, ghi một dòng nhật ký task_events. 1 bước.
//
// Vì sao vẫn gom về một file dù đã bỏ blockchain: route nào cũng tự UPDATE trạng thái thì sớm muộn
// có route quên ghi nhật ký, hay quên kiểm trạng thái. Một hàm duy nhất thì mọi hành động đều đi
// đúng một khuôn:
//   1. khóa dòng nhiệm vụ (FOR UPDATE)
//   2. kiểm LẠI trạng thái trên dữ liệu đã khóa
//   3. ghi dữ liệu riêng của hành động (bài nộp, phản hồi, xóa chat...) do route truyền vào
//   4. đổi trạng thái theo máy trạng thái chung (shared/taskStateMachine.js)
//   5. kiểm chữ ký của người làm trên đúng dataHash vừa tính (A GĐ6), rồi ghi nhật ký task_events
//   6. COMMIT, rồi mới báo realtime và ký biên nhận cho người làm (A GĐ7)
import { nextStatusAfter } from '@taskledger/shared';
import { httpError } from '../platform/http.js';
import { withTransaction } from '../platform/pool.js';
import {
  lockTaskRow,
  findTaskForPolicy,
  updateTaskStatus,
  markTaskHasFeedback,
  markTaskReworked,
  closeTask,
} from '../db/tasks.js';
import { insertTaskEvent } from '../db/taskEvents.js';
import { assertValidActionSignature } from './actionSignature.js';
import { issueEventReceipt } from '../audit/receipts.js';
import { integrations } from '../integrations/index.js';
import { isAllowedInStatus } from '../policy.js';

/**
 * Báo ai, loại thông báo gì sau mỗi hành động (mục 9.3). Không báo người vừa tự làm.
 * "Ai được làm, từ trạng thái nào, sang trạng thái nào" nằm ở shared/taskStateMachine.js (dùng chung
 * với trình duyệt); ở đây chỉ còn phần riêng của server là thông báo.
 */
export const TASK_NOTIFICATIONS = Object.freeze({
  accept: null, // T2: Lãnh đạo thấy qua task.updated
  feedback: { kind: 'FEEDBACK', recipients: 'leader' }, // T3
  submit: { kind: 'SUBMITTED', recipients: 'leader' }, // T4
  rework: { kind: 'REWORK', recipients: 'members' }, // T5
  complete: { kind: 'CLOSED', recipients: 'members' }, // T6
  cancel: { kind: 'CLOSED', recipients: 'members' }, // T7
});

/** Hash 32 byte 0: dùng cho hành động không kèm dữ liệu (nhận việc). */
export const ZERO_DATA_HASH = '0x' + '0'.repeat(64);

/**
 * Chạy một hành động T2 đến T7.
 *
 * @param {object} options
 * @param {object} options.user      người gọi (req.user), đã qua loadTaskForAction
 * @param {object} options.task      nhiệm vụ đã qua loadTaskForAction (đúng quyền, đúng vai)
 * @param {string} options.action    'accept' | 'feedback' | 'submit' | 'rework' | 'complete' | 'cancel'
 * @param {{ value: string, signedAt: string }} options.signature  chữ ký của người làm (A GĐ6)
 * @param {Function} [options.saveActionData]  async (connection, lockedTask) => { dataHash, ...thêm }
 *        Ghi dữ liệu riêng của hành động trong CÙNG transaction và trả hash để ghi nhật ký. Không
 *        truyền thì dataHash là 32 byte 0.
 * @returns {Promise<{ status: string, dataHash: string, receipt: object, [key: string]: any }>}
 */
export async function runTaskAction({ user, task, action, signature, saveActionData }) {
  if (!(action in TASK_NOTIFICATIONS)) throw new Error(`Hành động không tồn tại: ${action}`); // lỗi lập trình

  const result = await withTransaction(async connection => {
    // Bước 1 + 2: khóa dòng nhiệm vụ rồi kiểm LẠI trạng thái. Vì sao phải kiểm lần nữa dù
    // loadTaskForAction đã kiểm: giữa lúc đó và lúc này, một request khác có thể đã đổi trạng thái
    // (Lãnh đạo bấm Hủy đúng lúc Nhân viên bấm Nộp). Có FOR UPDATE thì request tới sau phải chờ
    // request tới trước COMMIT xong, rồi đọc ra trạng thái mới và bị từ chối đúng.
    const lockedTask = await lockTaskRow(connection, task.id);
    if (!lockedTask || !isAllowedInStatus(lockedTask, action)) {
      throw httpError(409, 'INVALID_STATE', 'Trạng thái hiện tại của nhiệm vụ không cho phép thao tác này.');
    }

    // Bước 3: dữ liệu riêng của hành động (ví dụ dòng bài nộp mới).
    const actionData = saveActionData ? await saveActionData(connection, lockedTask) : {};
    const dataHash = actionData.dataHash ?? ZERO_DATA_HASH;

    // Bước 4: đổi trạng thái. Trạng thái mới tính từ bảng chung, không gõ tay ở đây.
    const nextStatus = nextStatusAfter(lockedTask.status, action);
    await applyStatusChange(connection, { taskId: task.id, action, nextStatus, actionData });

    // Bước 5: chữ ký rồi nhật ký. Người làm lấy từ PHIÊN đăng nhập (user.id), không bao giờ lấy từ body.
    // Kiểm chữ ký SAU khi đã tính dataHash từ dữ liệu thật: chữ ký sai thì ném lỗi, cả transaction
    // rollback, bài nộp hay phản hồi vừa ghi ở bước 3 cũng mất theo.
    const verifiedSignature = await assertValidActionSignature({
      actorId: user.id,
      taskId: task.id,
      action,
      dataHash,
      signature,
    });
    let insertedEvent;
    try {
      insertedEvent = await insertTaskEvent(connection, {
        taskId: task.id,
        action,
        actorId: user.id,
        dataHash,
        signature: verifiedSignature,
      });
    } catch (error) {
      // Cột signature UNIQUE: cùng một chữ ký gửi lại lần hai (bấm hai lần, hay kẻ gian phát lại).
      if (error.code === 'ER_DUP_ENTRY') {
        throw httpError(409, 'SIGNATURE_REUSED', 'Chữ ký này đã được dùng. Hãy thao tác lại.');
      }
      throw error;
    }

    return { ...actionData, dataHash, status: nextStatus, insertedEvent };
  });

  // Bước 6: báo realtime SAU KHI đã COMMIT. Báo trước mà sau đó rollback thì người dùng thấy
  // "Đã nộp" trong khi database vẫn là trạng thái cũ. Báo lỗi thì chỉ ghi log: trạng thái ĐÃ đổi thật,
  // ném lỗi lúc này sẽ báo "thất bại" sai sự thật cho trình duyệt.
  await notifyParticipantsSafely(task.id, action, result.status);

  // Biên nhận ký SAU khi COMMIT: chỉ xác nhận những gì đã thật sự nằm trong nhật ký.
  const { insertedEvent, ...actionResult } = result;
  const receipt = await issueEventReceipt(insertedEvent, {
    taskId: task.id,
    action,
    actorId: user.id,
    dataHash: result.dataHash,
  });
  return { ...actionResult, receipt };
}

/** Thay đổi trong bảng tasks ứng với từng hành động (cột "Hệ quả" của bảng T2 đến T7). */
async function applyStatusChange(connection, { taskId, action, nextStatus, actionData }) {
  switch (action) {
    case 'accept':
    case 'submit':
      await updateTaskStatus(connection, { taskId, status: nextStatus });
      return;
    case 'feedback':
      await markTaskHasFeedback(connection, taskId); // trạng thái giữ nguyên (BR-04)
      return;
    case 'rework':
      await markTaskReworked(connection, taskId); // về IN_PROGRESS, số lần làm lại + 1
      return;
    case 'complete':
    case 'cancel':
      await closeTask(connection, {
        taskId,
        status: nextStatus,
        chatDigest: actionData.chatDigest,
        chatCount: actionData.chatCount,
      });
      return;
  }
}

/**
 * Gửi realtime qua M08, đúng định dạng mục 9.3:
 *   task.updated { taskId, status, hasFeedback } tới mọi người đang mở phòng của nhiệm vụ;
 *   notify { kind, taskId } tới từng người cần báo, kể cả khi họ không mở nhiệm vụ.
 * Chỉ gửi mã nhiệm vụ và trạng thái: KHÔNG BAO GIỜ gửi nội dung (dù là bản mã), để thông báo có lọt ra
 * đâu cũng không mang theo gì bí mật.
 *
 * Dùng cho cả T1 (POST /tasks gọi với action 'create').
 */
export async function notifyParticipantsSafely(taskId, action, status) {
  try {
    const task = await findTaskForPolicy(taskId);
    await integrations.broadcastToTask(taskId, {
      type: 'task.updated',
      taskId,
      status,
      hasFeedback: Boolean(task.has_feedback), // cột BOOLEAN của MySQL trả về 0/1
    });

    const notifyRule =
      action === 'create' ? { kind: 'ASSIGNED', recipients: 'members' } : TASK_NOTIFICATIONS[action];
    if (!notifyRule) return;
    const recipientIds = notifyRule.recipients === 'leader' ? [task.leader_id] : task.memberIds;
    for (const recipientId of recipientIds) {
      await integrations.notifyUser(recipientId, { type: 'notify', kind: notifyRule.kind, taskId });
    }
  } catch (notifyError) {
    console.error('Không gửi được thông báo realtime cho nhiệm vụ', taskId, notifyError);
  }
}
