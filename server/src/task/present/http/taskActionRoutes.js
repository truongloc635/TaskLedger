// Các API HÀNH ĐỘNG trên một nhiệm vụ (bảng T2 đến T7). Gắn vào /api/v1/tasks từ taskRoutes.js nên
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
// Luồng nằm ở application/taskService.js; mọi API hành động đi cùng một khuôn 3 bước:
//   1. Mở cửa: loadTaskForAction kiểm xem được không (404), đúng vai không (403), đúng trạng thái
//      không (409).
//   2. Kiểm body bằng schema zod.
//   3. Gọi runTaskAction: trong MỘT transaction ghi dữ liệu, đổi trạng thái, ghi nhật ký.
//
// Bản phi tập trung cũ cần 4 bước (lưu bản mã, ký giao dịch bằng ví, chờ đào block, báo txHash về).
// Giờ trả lời của API đã là trạng thái MỚI: trình duyệt không phải chờ gì thêm.
import { Router } from 'express';
import { asyncHandler } from '../../../platform/http.js';
import { taskService } from '../../wiring.js';
import { reasonSchema, submissionSchema, signedOnlySchema } from './schemas.js';
import { toTaskEventResponse } from './taskViews.js';

export const taskActionsRouter = Router();

// ---------- POST /tasks/:id/accept: Người nộp nhận việc (T2) ----------
//
// Body chỉ có chữ ký: nhận việc không kèm dữ liệu gì, nên dataHash trong nhật ký là 32 byte 0.
taskActionsRouter.post(
  '/:id/accept',
  asyncHandler(async (req, res) => {
    const task = await taskService.loadTaskForAction(req.user, req.params.id, 'accept');
    const input = signedOnlySchema.parse(req.body);
    const result = await taskService.accept(req.user, task, input);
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
    const task = await taskService.loadTaskForAction(req.user, req.params.id, 'feedback');
    const input = reasonSchema.parse(req.body);
    const result = await taskService.feedback(req.user, task, input);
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
    const task = await taskService.loadTaskForAction(req.user, req.params.id, 'submit');
    const input = submissionSchema.parse(req.body);
    const result = await taskService.submit(req.user, task, input);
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
    const task = await taskService.loadTaskForAction(req.user, req.params.id, 'rework');
    const input = reasonSchema.parse(req.body);
    const result = await taskService.rework(req.user, task, input);
    res.json({ reasonHash: result.reasonHash, status: result.status, receipt: result.receipt });
  }),
);

// ---------- POST /tasks/:id/complete và /cancel: kết thúc nhiệm vụ (T6, T7) ----------
//
// Khóa phòng chat, tính dấu vân tay, xóa chat, đóng nhiệm vụ: xem taskService.close. Body kiểm TRƯỚC
// khi khóa phòng chat: body sai thì trả 400 ngay, không làm nhóm chat bị chặn.
function closeTaskRoute(action) {
  return asyncHandler(async (req, res) => {
    const task = await taskService.loadTaskForAction(req.user, req.params.id, action);
    const input = signedOnlySchema.parse(req.body);
    const result = await taskService.close(req.user, task, action, input);
    res.json({
      status: result.status,
      chatDigest: result.chatDigest,
      chatCount: result.chatCount,
      receipt: result.receipt,
    });
  });
}

// Hoàn thành chỉ được khi SUBMITTED; Hủy được ở ASSIGNED, IN_PROGRESS, SUBMITTED (domain/policy.js).
taskActionsRouter.post('/:id/complete', closeTaskRoute('complete'));
taskActionsRouter.post('/:id/cancel', closeTaskRoute('cancel'));

// ---------- GET /tasks/:id/history: nhật ký hành động (US-21) ----------
//
// Ai xem được nhiệm vụ thì xem được nhật ký. Nhật ký chỉ có tên hành động, người làm, hash và thời
// điểm: không có nội dung mật nào, kể cả bản mã.
taskActionsRouter.get(
  '/:id/history',
  asyncHandler(async (req, res) => {
    const eventRows = await taskService.listHistory(req.user, req.params.id);
    res.json({ items: eventRows.map(toTaskEventResponse) });
  }),
);
