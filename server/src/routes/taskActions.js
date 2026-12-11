// Các API HÀNH ĐỘNG trên một nhiệm vụ (gói M05-R07, bảng T3 đến T7). Gắn vào /api/v1/tasks từ
// routes/tasks.js nên đã qua requireAuth.
//
// Mọi API ở đây đi cùng một khuôn 4 bước:
//   1. Mở cửa: loadTaskForAction kiểm xem được không (404), đúng vai không (403), đúng trạng thái
//      không (409), có ví chưa (400).
//   2. Kiểm body bằng schema zod.
//   3. Lưu BẢN MÃ và tự tính hash từ chính bản mã vừa lưu.
//   4. Trả "contractCall": tên hàm contract và tham số, để trình duyệt ký giao dịch bằng ví của người dùng.
//
// ĐIỀU QUAN TRỌNG NHẤT: các API này KHÔNG ĐỔI TRẠNG THÁI nhiệm vụ. Nộp bài xong, trạng thái vẫn là
// IN_PROGRESS. Chỉ khi giao dịch trên blockchain thành công thì applyChainEvent (GĐ6) mới đổi sang
// SUBMITTED (BR-09: blockchain là nguồn sự thật). Nếu server tự đổi ngay, người dùng có thể lưu bài
// nộp rồi không bao giờ ký giao dịch; database báo "Đã nộp" mà blockchain không có dấu vết nào, hai
// bên lệch nhau và lịch sử không còn kiểm chứng được.
import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { computeReasonHash, computeSubmissionHash } from '@taskledger/shared';
import { asyncHandler, httpError } from '../auth/index.js';
import { withTransaction } from '../db/pool.js';
import { insertFeedback, lockTaskRow } from '../db/tasks.js';
import { findNextSubmissionVersion, insertSubmission } from '../db/submissions.js';
import { lockUnusedSubmissionAttachment, attachToSubmission } from '../db/attachments.js';
import { integrations } from '../integrations/index.js';
import { isActorFor, isAllowedInStatus } from '../policy.js';
import { loadTaskForAction } from '../tasks/access.js';
import { reasonSchema, submissionSchema } from '../tasks/schemas.js';

export const taskActionsRouter = Router();

/**
 * Tham số để trình duyệt gọi một hàm của contract. chain_task_id là số do CONTRACT cấp khi tạo nhiệm
 * vụ (khác với id UUID trong database); contract chỉ biết số này. Nhiệm vụ đã qua PENDING_CHAIN thì
 * chắc chắn đã có số này.
 */
const contractCall = (method, ...args) => ({ method, args });

// ---------- POST /tasks/:id/feedback: báo "không thực hiện được" (T3) ----------
//
// Bất kỳ thành viên nào, khi nhiệm vụ đang ASSIGNED hoặc IN_PROGRESS. Không đổi trạng thái (BR-04):
// Lãnh đạo đọc lý do rồi tự quyết định hủy hay cho làm tiếp.
taskActionsRouter.post(
  '/:id/feedback',
  asyncHandler(async (req, res) => {
    const task = await loadTaskForAction(req.user, req.params.id, 'feedback');
    const { encReason } = reasonSchema.parse(req.body);

    // Lý do mã hóa bằng KHÓA NHIỆM VỤ, nên Lãnh đạo và các thành viên khác đều đọc được.
    const reasonHash = await computeReasonHash(encReason);
    const feedbackId = await insertFeedback({ taskId: task.id, userId: req.user.id, encReason, reasonHash });

    res.status(201).json({
      feedbackId,
      reasonHash,
      contractCall: contractCall('reportCannotDo', task.chain_task_id, reasonHash),
    });
  }),
);

// ---------- POST /tasks/:id/submissions: nộp bài (T4) ----------
//
// Chỉ Người nộp, khi nhiệm vụ đang IN_PROGRESS. Mỗi lần nộp là một phiên bản MỚI (BR-05).
taskActionsRouter.post(
  '/:id/submissions',
  asyncHandler(async (req, res) => {
    const submitter = req.user;
    const task = await loadTaskForAction(submitter, req.params.id, 'submit');
    const submissionInput = submissionSchema.parse(req.body);

    const savedSubmission = await withTransaction(async connection => {
      // Khóa dòng nhiệm vụ rồi kiểm LẠI trạng thái: giữa lúc loadTaskForAction đọc và lúc này, có
      // thể một request khác đã làm đổi trạng thái (ví dụ blockchain vừa xác nhận một lần nộp khác).
      const lockedTask = await lockTaskRow(connection, task.id);
      if (!isAllowedInStatus(lockedTask, 'submit')) {
        throw httpError(409, 'INVALID_STATE', 'Trạng thái hiện tại của nhiệm vụ không cho phép nộp bài.');
      }

      // File đính kèm: phải của chính Người nộp, đúng loại SUBMISSION, chưa thuộc bài nộp nào.
      const attachmentHashes = [];
      for (const attachmentId of submissionInput.attachmentIds) {
        const attachment = await lockUnusedSubmissionAttachment(connection, {
          attachmentId,
          ownerId: submitter.id,
        });
        if (!attachment) {
          throw httpError(400, 'INVALID_ATTACHMENT', 'File đính kèm không hợp lệ hoặc đã được dùng.');
        }
        attachmentHashes.push(attachment.sha256);
      }

      // Số phiên bản do SERVER đếm, không nhận từ trình duyệt: nếu nhận, người nộp có thể gửi
      // "version: 1" để đè lên bài cũ, hay nhảy cóc lên 99.
      const version = await findNextSubmissionVersion(connection, task.id);
      const submissionId = randomUUID(); // id bài nộp do server sinh: không cần bọc khóa trước như tasks.id
      const submissionHash = await computeSubmissionHash({
        chainTaskId: lockedTask.chain_task_id,
        version,
        encContent: submissionInput.encContent,
        attachmentHashes,
      });

      await insertSubmission(connection, {
        id: submissionId,
        taskId: task.id,
        version,
        submitterId: submitter.id,
        encContent: submissionInput.encContent,
        contentHash: submissionHash,
      });
      for (const attachmentId of submissionInput.attachmentIds) {
        await attachToSubmission(connection, { attachmentId, submissionId });
      }

      return { submissionId, version, submissionHash, chainTaskId: lockedTask.chain_task_id };
    });

    res.status(201).json({
      submissionId: savedSubmission.submissionId,
      version: savedSubmission.version,
      submissionHash: savedSubmission.submissionHash,
      contractCall: contractCall('submit', savedSubmission.chainTaskId, savedSubmission.submissionHash),
    });
  }),
);

// ---------- POST /tasks/:id/rework: yêu cầu làm lại (T5) ----------
//
// Chỉ Lãnh đạo, khi nhiệm vụ đang SUBMITTED. Server chỉ tính reasonHash để ghi lên chain. Theo bảng
// T5, lý do được "đăng vào chat": phần đăng tin là việc của phòng chat (M08), nên ở đây không lưu
// thêm bảng nào. Số lần làm lại chỉ tăng khi blockchain xác nhận (GĐ6).
taskActionsRouter.post(
  '/:id/rework',
  asyncHandler(async (req, res) => {
    const task = await loadTaskForAction(req.user, req.params.id, 'rework');
    const { encReason } = reasonSchema.parse(req.body);

    const reasonHash = await computeReasonHash(encReason);

    res.json({ reasonHash, contractCall: contractCall('requestRework', task.chain_task_id, reasonHash) });
  }),
);

// ---------- GET /tasks/:id/chat-digest: chuẩn bị Hoàn thành (T6) hoặc Hủy (T7) ----------
//
// Khi nhiệm vụ kết thúc, toàn bộ chat bị xóa vĩnh viễn (BR-06); chỉ còn lại "dấu vân tay" chatDigest
// ghi trên blockchain. Sau này ai nghi ngờ nội dung chat từng bị sửa thì so được với dấu vân tay này.
// Phòng chat bị khóa (M08) TRƯỚC khi tính, để không có tin nhắn nào lọt vào sau lúc tính dấu vân tay.
//
// Chỉ Lãnh đạo. Hủy được ở ASSIGNED, IN_PROGRESS, SUBMITTED; Hoàn thành chỉ được ở SUBMITTED.
taskActionsRouter.get(
  '/:id/chat-digest',
  asyncHandler(async (req, res) => {
    // Hủy là hành động "rộng" nhất (cho phép nhiều trạng thái nhất) nên dùng nó để mở cửa.
    const task = await loadTaskForAction(req.user, req.params.id, 'cancel');
    const { chatDigest, chatCount } = await integrations.computeChatDigest(task.id);
    const canComplete = isActorFor(req.user, task, 'complete') && isAllowedInStatus(task, 'complete');

    res.json({
      chatDigest,
      chatCount,
      contractCalls: {
        complete: canComplete ? contractCall('complete', task.chain_task_id, chatDigest) : null,
        cancel: contractCall('cancel', task.chain_task_id, chatDigest),
      },
    });
  }),
);
