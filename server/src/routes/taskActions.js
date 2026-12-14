// Các API HÀNH ĐỘNG trên một nhiệm vụ (bảng T2 đến T7). Gắn vào /api/v1/tasks từ routes/tasks.js nên
// đã qua requireAuth.
//
//   POST /tasks/:id/accept        T2 Người nộp nhận việc
//   POST /tasks/:id/feedback      T3 thành viên báo không thực hiện được { encReason }
//   POST /tasks/:id/submissions   T4 Người nộp nộp bài { encContent, attachmentIds }
//   POST /tasks/:id/rework        T5 Lãnh đạo yêu cầu làm lại { encReason }
//   POST /tasks/:id/complete      T6 Lãnh đạo duyệt hoàn thành
//   POST /tasks/:id/cancel        T7 Lãnh đạo hủy
//   GET  /tasks/:id/history       nhật ký mọi hành động của nhiệm vụ
//
// Mọi API hành động đi cùng một khuôn 3 bước:
//   1. Mở cửa: loadTaskForAction kiểm xem được không (404), đúng vai không (403), đúng trạng thái
//      không (409).
//   2. Kiểm body bằng schema zod.
//   3. Gọi runTaskAction: trong MỘT transaction ghi dữ liệu, đổi trạng thái, ghi nhật ký.
//
// Bản phi tập trung cũ cần 4 bước (lưu bản mã, ký giao dịch bằng ví, chờ đào block, báo txHash về).
// Giờ trả lời của API đã là trạng thái MỚI: trình duyệt không phải chờ gì thêm.
import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { computeReasonHash, computeSubmissionHash } from '@taskledger/shared';
import { asyncHandler, httpError } from '../platform/http.js';
import { insertFeedback } from '../db/tasks.js';
import { findNextSubmissionVersion, insertSubmission } from '../db/submissions.js';
import { lockUnusedSubmissionAttachment, attachToSubmission } from '../db/attachments.js';
import { listTaskEvents } from '../db/taskEvents.js';
import { integrations } from '../integrations/index.js';
import { loadTaskForAction, loadVisibleTask } from '../tasks/access.js';
import { runTaskAction } from '../tasks/runTaskAction.js';
import { reasonSchema, submissionSchema, signedOnlySchema } from '../tasks/schemas.js';

export const taskActionsRouter = Router();

// ---------- POST /tasks/:id/accept: Người nộp nhận việc (T2) ----------
//
// Body chỉ có chữ ký: nhận việc không kèm dữ liệu gì, nên dataHash trong nhật ký là 32 byte 0.
taskActionsRouter.post(
  '/:id/accept',
  asyncHandler(async (req, res) => {
    const task = await loadTaskForAction(req.user, req.params.id, 'accept');
    const { signature } = signedOnlySchema.parse(req.body);
    const result = await runTaskAction({ user: req.user, task, action: 'accept', signature });
    res.json({ status: result.status, receipt: result.receipt });
  }),
);

// ---------- POST /tasks/:id/feedback: báo "không thực hiện được" (T3) ----------
//
// Bất kỳ thành viên nào, khi nhiệm vụ đang ASSIGNED hoặc IN_PROGRESS. Không đổi trạng thái (BR-04):
// Lãnh đạo đọc lý do rồi tự quyết định hủy hay cho làm tiếp.
taskActionsRouter.post(
  '/:id/feedback',
  asyncHandler(async (req, res) => {
    const task = await loadTaskForAction(req.user, req.params.id, 'feedback');
    const { encReason, signature } = reasonSchema.parse(req.body);

    const result = await runTaskAction({
      user: req.user,
      task,
      action: 'feedback',
      signature,
      saveActionData: async connection => {
        // Lý do mã hóa bằng KHÓA NHIỆM VỤ, nên Lãnh đạo và các thành viên khác đều đọc được.
        // Server tự tính hash từ chính bản mã nó lưu, không nhận hash từ trình duyệt.
        const reasonHash = await computeReasonHash(encReason);
        const feedbackId = await insertFeedback(connection, {
          taskId: task.id,
          userId: req.user.id,
          encReason,
          reasonHash,
        });
        return { dataHash: reasonHash, feedbackId };
      },
    });

    res.status(201).json({
      feedbackId: result.feedbackId,
      reasonHash: result.dataHash,
      status: result.status,
      receipt: result.receipt,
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

    const result = await runTaskAction({
      user: submitter,
      task,
      action: 'submit',
      signature: submissionInput.signature,
      saveActionData: async connection => {
        // File đính kèm: phải của chính Người nộp, đúng loại SUBMISSION, chưa thuộc bài nộp nào.
        const attachmentHashes = [];
        for (const attachmentId of submissionInput.attachmentIds) {
          const attachment = await lockUnusedSubmissionAttachment(connection, {
            attachmentId,
            ownerId: submitter.id,
          });
          if (!attachment) {
            // Ném lỗi trong transaction -> rollback: không có bài nộp nửa vời, trạng thái không đổi.
            throw httpError(400, 'INVALID_ATTACHMENT', 'File đính kèm không hợp lệ hoặc đã được dùng.');
          }
          attachmentHashes.push(attachment.sha256);
        }

        // Số phiên bản do SERVER đếm (sau khi đã khóa dòng nhiệm vụ), không nhận từ trình duyệt: nếu
        // nhận, người nộp có thể gửi "version: 1" để đè lên bài cũ, hay nhảy cóc lên 99.
        const version = await findNextSubmissionVersion(connection, task.id);
        const submissionId = randomUUID();
        const submissionHash = await computeSubmissionHash({
          taskId: task.id,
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
        return { dataHash: submissionHash, submissionId, version };
      },
    });

    res.status(201).json({
      submissionId: result.submissionId,
      version: result.version,
      submissionHash: result.dataHash,
      status: result.status,
      receipt: result.receipt,
    });
  }),
);

// ---------- POST /tasks/:id/rework: yêu cầu làm lại (T5) ----------
//
// Chỉ Lãnh đạo, khi nhiệm vụ đang SUBMITTED. Lý do được trình duyệt đăng vào chat (M08); server chỉ
// ghi hash của lý do vào nhật ký để sau này đối chiếu được.
taskActionsRouter.post(
  '/:id/rework',
  asyncHandler(async (req, res) => {
    const task = await loadTaskForAction(req.user, req.params.id, 'rework');
    const { encReason, signature } = reasonSchema.parse(req.body);
    const reasonHash = await computeReasonHash(encReason);

    const result = await runTaskAction({
      user: req.user,
      task,
      action: 'rework',
      signature,
      saveActionData: async () => ({ dataHash: reasonHash }),
    });
    res.json({ reasonHash, status: result.status, receipt: result.receipt });
  }),
);

// ---------- POST /tasks/:id/complete và /cancel: kết thúc nhiệm vụ (T6, T7) ----------
//
// Khi nhiệm vụ kết thúc, toàn bộ chat bị xóa vĩnh viễn (BR-06); chỉ còn lại "dấu vân tay" chatDigest
// ghi trong nhật ký. Sau này ai giữ bản sao chat và nghi nội dung bị sửa thì so được với dấu vân tay.
//
// Thứ tự quan trọng:
//   1. KHÓA phòng chat rồi mới tính dấu vân tay: không tin nhắn nào lọt vào sau lúc tính.
//   2. Trong transaction: xóa chat, đóng nhiệm vụ, ghi nhật ký kèm chatDigest.
//   3. Transaction lỗi (ví dụ nhiệm vụ vừa bị người khác đóng) thì MỞ LẠI phòng: chat vẫn còn
//      nguyên, nhóm chat tiếp được ngay, không phải chờ 2 phút phòng tự mở.
function closeTaskRoute(action) {
  return asyncHandler(async (req, res) => {
    const task = await loadTaskForAction(req.user, req.params.id, action);
    // Kiểm body TRƯỚC khi khóa phòng chat: body sai thì trả 400 ngay, không làm nhóm chat bị chặn.
    const { signature } = signedOnlySchema.parse(req.body);
    const { chatDigest, chatCount } = await integrations.computeChatDigest(task.id); // khóa phòng + tính

    let result;
    try {
      result = await runTaskAction({
        user: req.user,
        task,
        action,
        signature,
        saveActionData: async connection => {
          await integrations.purgeChat(connection, task.id); // cùng transaction: đóng lỗi thì chat còn
          return { dataHash: chatDigest, chatDigest, chatCount };
        },
      });
    } catch (error) {
      integrations.unlockChat(task.id);
      throw error;
    }
    res.json({ status: result.status, chatDigest, chatCount, receipt: result.receipt });
  });
}

// Hoàn thành chỉ được khi SUBMITTED; Hủy được ở ASSIGNED, IN_PROGRESS, SUBMITTED (policy.js).
taskActionsRouter.post('/:id/complete', closeTaskRoute('complete'));
taskActionsRouter.post('/:id/cancel', closeTaskRoute('cancel'));

// ---------- GET /tasks/:id/history: nhật ký hành động (US-21) ----------
//
// Ai xem được nhiệm vụ thì xem được nhật ký. Nhật ký chỉ có tên hành động, người làm, hash và thời
// điểm: không có nội dung mật nào, kể cả bản mã.
taskActionsRouter.get(
  '/:id/history',
  asyncHandler(async (req, res) => {
    const task = await loadVisibleTask(req.user, req.params.id);
    const eventRows = await listTaskEvents(task.id);
    res.json({
      items: eventRows.map(eventRow => ({
        id: Number(eventRow.id), // BIGINT: mysql2 có thể trả chuỗi, đổi về số cho dễ dùng
        action: eventRow.action,
        actorId: eventRow.actor_id,
        actorName: eventRow.actor_name, // null nếu tài khoản đã bị xóa
        dataHash: eventRow.data_hash,
        // GĐ6: chữ ký của người làm (null với dòng ghi trước GĐ6). Trả ra để bất kỳ ai cũng tự kiểm được.
        signature: eventRow.signature,
        signedAt: eventRow.signed_at,
        // GĐ7: khóa ký công khai của người làm, để tab "Kiểm tra toàn vẹn" tự kiểm chữ ký trên trình duyệt.
        actorSigningPublicKey: eventRow.actor_signing_public_key,
        // GĐ5: hai mắt xích của chuỗi hash. Trả cho trình duyệt để người dùng có thể giữ lại entryHash
        // làm bằng chứng (GĐ7 biên nhận dựa trên đúng con số này).
        prevHash: eventRow.prev_hash,
        entryHash: eventRow.entry_hash,
        at: eventRow.created_at,
      })),
    });
  }),
);
