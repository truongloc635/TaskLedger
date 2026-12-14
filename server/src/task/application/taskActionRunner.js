// taskActionRunner (task/application): MÁY TRẠNG THÁI của nhiệm vụ (bản tập trung). Đây là nơi DUY NHẤT đổi trạng thái.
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
import { appError, ERROR_KIND } from '../../platform/errors.js';
import { isAllowedInStatus } from '../domain/policy.js';
import { assertValidActionSignature } from '../domain/actionSignature.js';
import { invalidState, notificationRecipients, ZERO_DATA_HASH } from '../domain/taskRules.js';

export { ZERO_DATA_HASH };

const ACTIONS = ['accept', 'feedback', 'submit', 'rework', 'complete', 'cancel'];

/**
 * @param {object} deps
 * @param {import('./port/ports.js').TaskRepository} deps.tasks
 * @param {import('./port/ports.js').TaskEventRepository} deps.taskEvents
 * @param {import('./port/ports.js').UserDirectory} deps.directory
 * @param {import('./port/ports.js').Realtime} deps.realtime
 * @param {import('./port/ports.js').Transaction} deps.transaction
 * @param {Function} deps.issueEventReceipt  từ receipts.js
 */
export function makeTaskActionRunner({
  tasks,
  taskEvents,
  directory,
  realtime,
  transaction,
  issueEventReceipt,
}) {
  /**
   * Kiểm chữ ký của người làm trên đúng dataHash server vừa tính (A GĐ6). Khóa ký công khai hỏi phần
   * identity (người làm lấy từ PHIÊN, không bao giờ từ body); phép kiểm là hàm thuần ở domain.
   */
  async function verifyActionSignature({ actorId, taskId, action, dataHash, signature }) {
    const signingPublicKey = await directory.findSigningPublicKey(actorId);
    return assertValidActionSignature({ signingPublicKey, actorId, taskId, action, dataHash, signature });
  }

  /**
   * Chạy một hành động T2 đến T7.
   *
   * @param {object} options
   * @param {object} options.user      người gọi, đã qua loadTaskForAction
   * @param {object} options.task      nhiệm vụ đã qua loadTaskForAction (đúng quyền, đúng vai)
   * @param {string} options.action    'accept' | 'feedback' | 'submit' | 'rework' | 'complete' | 'cancel'
   * @param {{ value: string, signedAt: string }} options.signature  chữ ký của người làm (A GĐ6)
   * @param {Function} [options.saveActionData]  async (connection, lockedTask) => { dataHash, ...thêm }
   *        Ghi dữ liệu riêng của hành động trong CÙNG transaction và trả hash để ghi nhật ký. Không
   *        truyền thì dataHash là 32 byte 0.
   * @returns {Promise<{ status: string, dataHash: string, receipt: object, [key: string]: any }>}
   */
  async function runTaskAction({ user, task, action, signature, saveActionData }) {
    if (!ACTIONS.includes(action)) throw new Error(`Hành động không tồn tại: ${action}`); // lỗi lập trình

    const result = await transaction(async connection => {
      // Bước 1 + 2: khóa dòng nhiệm vụ rồi kiểm LẠI trạng thái. Vì sao phải kiểm lần nữa dù
      // loadTaskForAction đã kiểm: giữa lúc đó và lúc này, một request khác có thể đã đổi trạng thái
      // (Lãnh đạo bấm Hủy đúng lúc Nhân viên bấm Nộp). Có FOR UPDATE thì request tới sau phải chờ
      // request tới trước COMMIT xong, rồi đọc ra trạng thái mới và bị từ chối đúng.
      const lockedTask = await tasks.lockTaskRow(connection, task.id);
      if (!lockedTask || !isAllowedInStatus(lockedTask, action)) throw invalidState();

      // Bước 3: dữ liệu riêng của hành động (ví dụ dòng bài nộp mới).
      const actionData = saveActionData ? await saveActionData(connection, lockedTask) : {};
      const dataHash = actionData.dataHash ?? ZERO_DATA_HASH;

      // Bước 4: đổi trạng thái. Trạng thái mới tính từ bảng chung, không gõ tay ở đây.
      const nextStatus = nextStatusAfter(lockedTask.status, action);
      await applyStatusChange(connection, { taskId: task.id, action, nextStatus, actionData });

      // Bước 5: chữ ký rồi nhật ký. Kiểm chữ ký SAU khi đã tính dataHash từ dữ liệu thật: chữ ký sai
      // thì ném lỗi, cả transaction rollback, bài nộp hay phản hồi vừa ghi ở bước 3 cũng mất theo.
      const verifiedSignature = await verifyActionSignature({
        actorId: user.id,
        taskId: task.id,
        action,
        dataHash,
        signature,
      });
      let insertedEvent;
      try {
        insertedEvent = await taskEvents.insertTaskEvent(connection, {
          taskId: task.id,
          action,
          actorId: user.id,
          dataHash,
          signature: verifiedSignature,
        });
      } catch (error) {
        // Cột signature UNIQUE: cùng một chữ ký gửi lại lần hai (bấm hai lần, hay kẻ gian phát lại).
        if (error.code === 'ER_DUP_ENTRY') {
          throw appError(
            ERROR_KIND.CONFLICT,
            'SIGNATURE_REUSED',
            'Chữ ký này đã được dùng. Hãy thao tác lại.',
          );
        }
        throw error;
      }

      return { ...actionData, dataHash, status: nextStatus, insertedEvent };
    });

    // Bước 6: báo realtime SAU KHI đã COMMIT. Báo trước mà sau đó rollback thì người dùng thấy
    // "Đã nộp" trong khi database vẫn là trạng thái cũ. Báo lỗi thì chỉ ghi log: trạng thái ĐÃ đổi
    // thật, ném lỗi lúc này sẽ báo "thất bại" sai sự thật cho trình duyệt.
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
        await tasks.updateTaskStatus(connection, { taskId, status: nextStatus });
        return;
      case 'feedback':
        await tasks.markTaskHasFeedback(connection, taskId); // trạng thái giữ nguyên (BR-04)
        return;
      case 'rework':
        await tasks.markTaskReworked(connection, taskId); // về IN_PROGRESS, số lần làm lại + 1
        return;
      case 'complete':
      case 'cancel':
        await tasks.closeTask(connection, {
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
   * Chỉ gửi mã nhiệm vụ và trạng thái: KHÔNG BAO GIỜ gửi nội dung (dù là bản mã).
   * Dùng cho cả T1 (tạo nhiệm vụ gọi với action 'create').
   */
  async function notifyParticipantsSafely(taskId, action, status) {
    try {
      const task = await tasks.findTaskForPolicy(taskId);
      await realtime.broadcastToTask(taskId, {
        type: 'task.updated',
        taskId,
        status,
        hasFeedback: Boolean(task.has_feedback), // cột BOOLEAN của MySQL trả về 0/1
      });
      const { kind, recipientIds } = notificationRecipients(task, action);
      for (const recipientId of recipientIds) {
        await realtime.notifyUser(recipientId, { type: 'notify', kind, taskId });
      }
    } catch (notifyError) {
      console.error('Không gửi được thông báo realtime cho nhiệm vụ', taskId, notifyError);
    }
  }

  return { runTaskAction, verifyActionSignature, notifyParticipantsSafely };
}
