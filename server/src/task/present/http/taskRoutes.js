// Router /api/v1/tasks: API nghiệp vụ nhiệm vụ (gói M05).
//
// Vị trí trong luồng:
//   trình duyệt (M07) mã hóa nội dung bằng thư viện M06
//     -> gọi API ở file này
//     -> server kiểm tra, lưu BẢN MÃ vào MySQL, tự tính formHash, ghi nhật ký task_events
//     -> nhiệm vụ ở trạng thái ASSIGNED ngay, thành viên nhận thông báo.
//
// Điều cốt lõi: server KHÔNG BAO GIỜ thấy nội dung thật của nhiệm vụ. Tiêu đề, mô tả đến đây đã là
// bản mã { ct, iv } (khóa nằm ở trình duyệt), nên dù hacker hay Quản trị viên đọc thẳng database
// cũng chỉ thấy chuỗi vô nghĩa (R-ACL-06).
//
// ===== Tiến độ theo giai đoạn =====
// GĐ1: bản thô, tạo và xem được nhiệm vụ.
// GĐ2: tách SQL sang db/, kiểm tra body bằng zod, transaction, server tự tính formHash.
// GĐ3: vá lỗ hổng IDOR:
//   - Mọi quyền xem đi qua domain/policy.js. Không có quyền thì trả 404 y như nhiệm vụ không tồn tại.
//   - Chỉ trả keyWrap của chính người gọi.
//   - Thêm GET /tasks có danh sách và phân trang; nhiệm vụ đã kết thúc thì Nhân viên chỉ thấy bản tóm tắt.
//   - Mở chi tiết nhiệm vụ thì ghi nhật ký TASK_OPENED.
// GĐ5: các hành động nhận việc, phản hồi, nộp bài, làm lại, hoàn thành, hủy nằm ở taskActionRoutes.js.
// Bản tập trung (A GĐ1): bỏ blockchain. Tạo xong là ASSIGNED, không còn PENDING_CHAIN; mọi hành động
// đổi trạng thái ngay trong database qua application/taskActionRunner.js và ghi nhật ký task_events.
// GĐ7: Lãnh đạo xem các phiên bản bài nộp (GET /tasks/:id/submissions); kho lưu trữ ở archiveRoutes.js.
// GĐ8: chi tiết nhiệm vụ kèm danh sách file của form giao; upload, tải file ở attachmentRoutes.js.
// GĐ1c microservice: luồng nghiệp vụ chuyển sang application/taskService.js, luật sang domain/. File
// này chỉ còn: kiểm hình dạng body (zod), gọi use case, chọn trường trả ra (taskViews.js).
import { Router } from 'express';
import { ROLE } from '@taskledger/shared';
import { requireAuth, requireRole } from '../../infra/identity.js';
import { asyncHandler } from '../../../platform/http.js';
import { TASK_PAGE_SIZE } from '../../infra/mysql/taskRepository.js';
import { seesOnlyClosedSummary } from '../../domain/policy.js';
import { taskService } from '../../wiring.js';
import { taskActionsRouter } from './taskActionRoutes.js';
import { createTaskSchema, listTasksQuerySchema, listDeadlinesQuerySchema } from './schemas.js';
import { clientOf } from './client.js';
import {
  toTaskResponse,
  toClosedSummaryResponse,
  toTaskListItem,
  toAttachmentResponse,
  toFeedbackResponse,
  toSubmissionResponse,
} from './taskViews.js';

export const tasksRouter = Router();

// Mọi API nhiệm vụ đều cần đăng nhập ĐẦY ĐỦ (đã đổi mật khẩu tạm, đã bật 2FA): dùng lại
// requireAuth của phần identity, không tự kiểm tra cookie lần nữa ở đây.
tasksRouter.use(requireAuth);

// ---------- POST /tasks: Lãnh đạo tạo nhiệm vụ (M05-R04) ----------
//
// Chỉ Lãnh đạo được giao nhiệm vụ (bảng phân quyền mục 2). Nhân viên, Quản trị viên nhận 403.
tasksRouter.post(
  '/',
  requireRole(ROLE.LEADER),
  asyncHandler(async (req, res) => {
    // Kiểm hình thức của body (kiểu dữ liệu, kích thước, quan hệ giữa các trường). Sai thì zod ném
    // ZodError, errorHandler đổi thành 400 VALIDATION. Các luật còn lại nằm trong createTask.
    const taskInput = createTaskSchema.parse(req.body);
    const created = await taskService.createTask(req.user, taskInput);
    res.status(201).json(created);
  }),
);

// ---------- GET /tasks?status=&page=: danh sách nhiệm vụ (M05-R05) ----------
//
// Quản trị viên không có danh sách nhiệm vụ (R-ACL-06): chặn 403 ngay từ vai trò. Ở đây trả 403 được
// vì câu trả lời "Quản trị viên không dùng chức năng này" không làm lộ nhiệm vụ cụ thể nào.
tasksRouter.get(
  '/',
  requireRole(ROLE.LEADER, ROLE.STAFF),
  asyncHandler(async (req, res) => {
    const { status = null, page } = listTasksQuerySchema.parse(req.query);
    const viewer = req.user;
    const { taskRows, total } = await taskService.listTasks(viewer, { status, page });

    const items = taskRows.map(taskRow => {
      const keyWrap = taskRow.key_wrap; // khóa của chính người xem, để giải mã tiêu đề
      if (seesOnlyClosedSummary(viewer, taskRow)) return { ...toClosedSummaryResponse(taskRow), keyWrap };
      return { ...toTaskListItem(taskRow), keyWrap };
    });
    res.json({ items, total, page, pageSize: TASK_PAGE_SIZE });
  }),
);

// ---------- GET /tasks/stats và GET /tasks/deadlines: trang Tổng quan (giao diện 2.0, SC06B) ----------
//
// PHẢI khai báo TRƯỚC route '/:id': Express so route theo thứ tự khai báo, để sau thì "/stats" bị hiểu
// là nhiệm vụ có id "stats" và trả 404.
// Quản trị viên không có trang này (R-ACL-06), như danh sách nhiệm vụ.
tasksRouter.get(
  '/stats',
  requireRole(ROLE.LEADER, ROLE.STAFF),
  asyncHandler(async (req, res) => {
    res.json(await taskService.getTaskStats(req.user));
  }),
);

tasksRouter.get(
  '/deadlines',
  requireRole(ROLE.LEADER, ROLE.STAFF),
  asyncHandler(async (req, res) => {
    const { from, to } = listDeadlinesQuerySchema.parse(req.query);
    const taskRows = await taskService.listDeadlines(req.user, { from, to });
    // Mỗi dòng kèm khóa của CHÍNH người xem để trình duyệt giải tiêu đề, như danh sách nhiệm vụ.
    res.json({ items: taskRows.map(taskRow => ({ ...toTaskListItem(taskRow), keyWrap: taskRow.key_wrap })) });
  }),
);

// ---------- GET /tasks/:id: xem một nhiệm vụ (M05-R06) ----------
tasksRouter.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const viewer = req.user;
    // Kiểm quyền (không có quyền hay không tồn tại đều là 404) và ghi nhật ký TASK_OPENED.
    const { task, keyWrap } = await taskService.openTask(viewer, req.params.id, clientOf(req));

    // Trả dữ liệu theo đúng mức được xem.
    if (seesOnlyClosedSummary(viewer, task)) {
      return res.json({ ...toClosedSummaryResponse(task), keyWrap });
    }
    const { feedbackRows, attachmentRows, leaderPublicKey } = await taskService.loadTaskDetails(task);
    res.json({
      ...toTaskResponse(task),
      memberIds: task.memberIds, // chỉ id thành viên, KHÔNG kèm keyWrap của họ
      keyWrap,
      // Khóa công khai thì ai biết cũng không sao; giao diện hiện dấu vân tay để Nhân viên đối chiếu
      // trực tiếp với Lãnh đạo, phòng server bị chiếm tráo khóa của kẻ gian vào đây.
      leaderPublicKey,
      attachments: attachmentRows.map(toAttachmentResponse),
      feedbacks: feedbackRows.map(toFeedbackResponse),
    });
  }),
);

// ---------- GET /tasks/:id/submissions: Lãnh đạo xem mọi phiên bản bài nộp (M05-R08) ----------
tasksRouter.get(
  '/:id/submissions',
  asyncHandler(async (req, res) => {
    const submissionItems = await taskService.listSubmissions(req.user, req.params.id, clientOf(req));
    res.json({ items: submissionItems.map(toSubmissionResponse) });
  }),
);

// Các API hành động trên một nhiệm vụ (/tasks/:id/accept, /feedback, /submissions, /rework,
// /complete, /cancel, /history). Đặt ở file riêng cho dễ đọc; vẫn nằm dưới /api/v1/tasks và vẫn qua
// requireAuth ở đầu file này.
tasksRouter.use(taskActionsRouter);
