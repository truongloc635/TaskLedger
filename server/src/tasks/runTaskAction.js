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
//   4. đổi trạng thái theo bảng TASK_TRANSITIONS
//   5. ghi nhật ký task_events
//   6. COMMIT, rồi mới báo realtime
import { TASK_STATUS } from '@taskledger/shared';
import { httpError } from '../auth/index.js';
import { withTransaction } from '../db/pool.js';
import {
  lockTaskRow,
  findTaskForPolicy,
  updateTaskStatus,
  markTaskHasFeedback,
  markTaskReworked,
  closeTask,
} from '../db/tasks.js';
import { insertTaskEvent } from '../db/taskEvents.js';
import { integrations } from '../integrations/index.js';
import { isAllowedInStatus } from '../policy.js';

/**
 * Bảng chuyển trạng thái T2 đến T7 (T1 là tạo nhiệm vụ, nằm ở POST /tasks):
 *   nextStatus  trạng thái sau hành động (null = giữ nguyên, ví dụ phản hồi T3 theo BR-04)
 *   notify      báo ai, loại thông báo gì (mục 9.3). Không báo người vừa tự làm.
 * "Từ trạng thái nào được làm" nằm ở policy.js (TASK_ACTION_RULES), không viết lại ở đây.
 */
export const TASK_TRANSITIONS = Object.freeze({
  accept: { nextStatus: TASK_STATUS.IN_PROGRESS, notify: null }, // T2: Lãnh đạo thấy qua task.updated
  feedback: { nextStatus: null, notify: { kind: 'FEEDBACK', recipients: 'leader' } }, // T3
  submit: { nextStatus: TASK_STATUS.SUBMITTED, notify: { kind: 'SUBMITTED', recipients: 'leader' } }, // T4
  rework: { nextStatus: TASK_STATUS.IN_PROGRESS, notify: { kind: 'REWORK', recipients: 'members' } }, // T5
  complete: { nextStatus: TASK_STATUS.COMPLETED, notify: { kind: 'CLOSED', recipients: 'members' } }, // T6
  cancel: { nextStatus: TASK_STATUS.CANCELLED, notify: { kind: 'CLOSED', recipients: 'members' } }, // T7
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
 * @param {Function} [options.saveActionData]  async (connection, lockedTask) => { dataHash, ...thêm }
 *        Ghi dữ liệu riêng của hành động trong CÙNG transaction và trả hash để ghi nhật ký. Không
 *        truyền thì dataHash là 32 byte 0.
 * @returns {Promise<{ status: string, dataHash: string, [key: string]: any }>}
 */
export async function runTaskAction({ user, task, action, saveActionData }) {
  const transition = TASK_TRANSITIONS[action];
  if (!transition) throw new Error(`Hành động không tồn tại: ${action}`); // lỗi lập trình, không phải lỗi người dùng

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

    // Bước 4: đổi trạng thái.
    await applyStatusChange(connection, { taskId: task.id, action, actionData });

    // Bước 5: nhật ký. Người làm lấy từ PHIÊN đăng nhập (user.id), không bao giờ lấy từ body.
    await insertTaskEvent(connection, { taskId: task.id, action, actorId: user.id, dataHash });

    return { ...actionData, dataHash, status: transition.nextStatus ?? lockedTask.status };
  });

  // Bước 6: báo realtime SAU KHI đã COMMIT. Báo trước mà sau đó rollback thì người dùng thấy
  // "Đã nộp" trong khi database vẫn là trạng thái cũ. Báo lỗi thì chỉ ghi log: trạng thái ĐÃ đổi thật,
  // ném lỗi lúc này sẽ báo "thất bại" sai sự thật cho trình duyệt.
  await notifyParticipantsSafely(task.id, action, result.status);
  return result;
}

/** Thay đổi trong bảng tasks ứng với từng hành động (cột "Hệ quả" của bảng T2 đến T7). */
async function applyStatusChange(connection, { taskId, action, actionData }) {
  switch (action) {
    case 'accept':
    case 'submit':
      await updateTaskStatus(connection, { taskId, status: TASK_TRANSITIONS[action].nextStatus });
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
        status: TASK_TRANSITIONS[action].nextStatus,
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
      action === 'create' ? { kind: 'ASSIGNED', recipients: 'members' } : TASK_TRANSITIONS[action].notify;
    if (!notifyRule) return;
    const recipientIds = notifyRule.recipients === 'leader' ? [task.leader_id] : task.memberIds;
    for (const recipientId of recipientIds) {
      await integrations.notifyUser(recipientId, { type: 'notify', kind: notifyRule.kind, taskId });
    }
  } catch (notifyError) {
    console.error('Không gửi được thông báo realtime cho nhiệm vụ', taskId, notifyError);
  }
}
