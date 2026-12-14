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
//   - Mọi quyền xem đi qua policy.js. Không có quyền thì trả 404 y như nhiệm vụ không tồn tại.
//   - Chỉ trả keyWrap của chính người gọi.
//   - Thêm GET /tasks có danh sách và phân trang; nhiệm vụ đã kết thúc thì Nhân viên chỉ thấy bản tóm tắt.
//   - Mở chi tiết nhiệm vụ thì ghi nhật ký TASK_OPENED.
// GĐ5: các hành động nhận việc, phản hồi, nộp bài, làm lại, hoàn thành, hủy nằm ở routes/taskActions.js.
// Bản tập trung (A GĐ1): bỏ blockchain. Tạo xong là ASSIGNED, không còn PENDING_CHAIN; mọi hành động
// đổi trạng thái ngay trong database qua tasks/runTaskAction.js và ghi nhật ký task_events.
// GĐ7: Lãnh đạo xem các phiên bản bài nộp (GET /tasks/:id/submissions); kho lưu trữ ở routes/archive.js.
// GĐ8: chi tiết nhiệm vụ kèm danh sách file của form giao; upload, tải file ở routes/attachments.js.
import { Router } from 'express';
import { ROLE, INITIAL_TASK_STATUS, computeFormHash } from '@taskledger/shared';
import { requireAuth, requireRole, logAccess } from '../auth/index.js';
import { asyncHandler, httpError } from '../platform/http.js';
import { withTransaction } from '../platform/pool.js';
import {
  insertTask,
  insertTaskMember,
  findTaskFeedbacks,
  listTasksForLeader,
  listTasksForStaff,
  TASK_PAGE_SIZE,
} from '../db/tasks.js';
import { lockUnusedTaskFormAttachment, attachToTask } from '../db/attachments.js';
import { findTaskMemberCandidate, findKeys } from '../db/users.js';
import { seesOnlyClosedSummary, canViewSubmissions } from '../policy.js';
import { findSubmissions } from '../db/submissions.js';
import { insertTaskEvent } from '../db/taskEvents.js';
import { findSubmissionAttachments, findTaskAttachments } from '../db/attachments.js';
import { loadVisibleTask, findCallerKeyWrap } from '../tasks/access.js';
import { taskActionsRouter } from './taskActions.js';
import { notifyParticipantsSafely } from '../tasks/runTaskAction.js';
import { assertValidActionSignature } from '../tasks/actionSignature.js';
import { createTaskSchema, listTasksQuerySchema, MIN_DEADLINE_AHEAD_SECONDS } from '../tasks/schemas.js';
import { issueEventReceipt } from '../audit/receipts.js';

export const tasksRouter = Router();

// Mọi API nhiệm vụ đều cần đăng nhập ĐẦY ĐỦ (đã đổi mật khẩu tạm, đã bật 2FA): dùng lại
// requireAuth của M02, không tự kiểm tra cookie lần nữa ở đây.
tasksRouter.use(requireAuth);

/**
 * Đổi một dòng bảng tasks (tên cột kiểu snake_case của MySQL) sang dạng trả cho trình duyệt
 * (camelCase). Tách riêng hàm này để chọn RÕ từng trường được phép đi ra ngoài: thêm cột mới vào
 * bảng sau này cũng không tự động bị lộ ra API.
 */
function toTaskResponse(taskRow) {
  return {
    id: taskRow.id,
    leaderId: taskRow.leader_id,
    submitterId: taskRow.submitter_id,
    classification: taskRow.classification,
    encTitle: taskRow.enc_title, // bản mã, server không đọc được
    encDescription: taskRow.enc_description,
    formHash: taskRow.form_hash,
    deadline: taskRow.deadline,
    status: taskRow.status,
    hasFeedback: Boolean(taskRow.has_feedback),
    reworkCount: taskRow.rework_count,
    createdAt: taskRow.created_at,
    closedAt: taskRow.closed_at,
  };
}

/**
 * Bản TÓM TẮT cho Nhân viên khi nhiệm vụ đã kết thúc (BR-07): chỉ id, tiêu đề, trạng thái, ngày kết
 * thúc. Không có mô tả, không có danh sách thành viên hay phản hồi. Viết thành hàm riêng thay vì
 * "xóa bớt trường" khỏi bản đầy đủ: liệt kê thứ ĐƯỢC đưa ra an toàn hơn liệt kê thứ phải giấu,
 * vì quên giấu một trường là lộ, còn quên đưa một trường thì chỉ thiếu.
 */
function toClosedSummaryResponse(taskRow) {
  return {
    id: taskRow.id,
    encTitle: taskRow.enc_title,
    status: taskRow.status,
    closedAt: taskRow.closed_at,
  };
}

const nowInSeconds = () => Math.floor(Date.now() / 1000);

/**
 * Kiểm tra TỪNG thành viên trong database (R-ACL-03: "server kiểm tra lại, không tin trình
 * duyệt"). Trình duyệt chỉ gửi userId; vai trò, cấp mật, khóa công khai phải lấy từ database, vì đó là dữ liệu
 * do Quản trị viên quản lý, người dùng không sửa được.
 *
 * Một người được làm thành viên khi:
 *   - là Nhân viên (STAFF) đang hoạt động (ACTIVE): không giao việc cho tài khoản bị khóa, vô hiệu;
 *   - đã tạo cặp khóa (có khóa công khai): Lãnh đạo bọc khóa nhiệm vụ bằng khóa công khai này, người
 *     chưa có khóa thì không bao giờ mở được nhiệm vụ;
 *   - có cấp mật >= cấp mật nhiệm vụ (R-ACL-01): người cấp Mật không được thấy việc Tuyệt mật.
 */
async function checkTaskMembers(members, classification) {
  for (const [index, member] of members.entries()) {
    const memberNumber = index + 1; // báo lỗi theo số thứ tự người dùng nhìn thấy: 1, 2, 3...
    const candidate = await findTaskMemberCandidate(member.userId);

    if (!candidate || candidate.role !== ROLE.STAFF || candidate.status !== 'ACTIVE') {
      throw httpError(
        400,
        'INVALID_MEMBER',
        `Thành viên thứ ${memberNumber} không phải nhân viên đang hoạt động.`,
      );
    }
    if (!candidate.has_keys) {
      throw httpError(400, 'INVALID_MEMBER', `Thành viên thứ ${memberNumber} chưa tạo khóa mã hóa.`);
    }
    if (candidate.clearance < classification) {
      throw httpError(400, 'INVALID_MEMBER', `Thành viên thứ ${memberNumber} không đủ cấp mật.`);
    }
  }
}

// ---------- POST /tasks: Lãnh đạo tạo nhiệm vụ (M05-R04) ----------
//
// Chỉ Lãnh đạo được giao nhiệm vụ (bảng phân quyền mục 2). Nhân viên, Quản trị viên nhận 403.
tasksRouter.post(
  '/',
  requireRole(ROLE.LEADER),
  asyncHandler(async (req, res) => {
    // Bước 1: kiểm tra hình thức của body (kiểu dữ liệu, kích thước, quan hệ giữa các trường).
    // Sai thì zod ném ZodError, errorHandler của M02 đổi thành 400 VALIDATION.
    const taskInput = createTaskSchema.parse(req.body);
    const leader = req.user; // lấy từ PHIÊN đăng nhập, không lấy từ body: không ai mạo danh được

    // Bước 2: kiểm tra các điều kiện phụ thuộc người gọi và thời điểm hiện tại.
    if (taskInput.classification > leader.clearance) {
      // R-ACL-02: Lãnh đạo cấp Mật không được tạo việc Tuyệt mật, nếu không sẽ "tự nâng quyền" mình.
      throw httpError(400, 'CLASSIFICATION_TOO_HIGH', 'Cấp mật nhiệm vụ không được cao hơn cấp mật của bạn.');
    }
    if (taskInput.deadline < nowInSeconds() + MIN_DEADLINE_AHEAD_SECONDS) {
      throw httpError(400, 'DEADLINE_TOO_SOON', 'Hạn chót phải cách hiện tại ít nhất 1 giờ.');
    }

    // Bước 3: kiểm tra thành viên trong database. Thành viên thứ 3 sai thì dừng ở đây, CHƯA ghi gì.
    await checkTaskMembers(taskInput.members, taskInput.classification);

    // Bước 4: ghi vào database trong MỘT transaction.
    // Vì sao cần transaction: tạo một nhiệm vụ là ghi vào 4 bảng (tasks, task_members, attachments,
    // task_events).
    // Nếu lệnh thứ 2 lỗi (mất kết nối, vi phạm khóa ngoại...) mà không có transaction thì lệnh thứ
    // nhất vẫn còn đó: một nhiệm vụ "mồ côi" không có thành viên. Có transaction thì hoặc TẤT CẢ
    // được ghi, hoặc KHÔNG GÌ được ghi (rollback), không có trạng thái nửa vời.
    let formHash;
    let createEvent; // dòng nhật ký 'create' vừa ghi, để ký biên nhận sau khi COMMIT (A GĐ7)
    try {
      formHash = await withTransaction(async connection => {
        // 4a. Khóa và kiểm tra file đính kèm: phải của chính Lãnh đạo và chưa thuộc nhiệm vụ nào.
        const attachmentHashes = [];
        for (const attachmentId of taskInput.attachmentIds) {
          const attachment = await lockUnusedTaskFormAttachment(connection, {
            attachmentId,
            ownerId: leader.id,
          });
          if (!attachment) {
            // Ném lỗi trong transaction -> withTransaction tự rollback.
            throw httpError(400, 'INVALID_ATTACHMENT', 'File đính kèm không hợp lệ hoặc đã được dùng.');
          }
          attachmentHashes.push(attachment.sha256);
        }

        // 4b. Tự tính formHash (mục 8). Vì sao server tự tính, không nhận hash từ trình duyệt:
        // nếu nhận, kẻ gian gửi hash của nội dung A kèm bản mã của nội dung B; nhật ký ghi hash A,
        // database lưu B, và không ai phát hiện. Server tính từ chính bản mã nó lưu thì hash trong
        // nhật ký luôn khớp với thứ đang nằm trong database.
        const computedFormHash = await computeFormHash({
          encTitle: taskInput.encTitle,
          encDescription: taskInput.encDescription,
          attachmentHashes,
          classification: taskInput.classification,
          deadlineSeconds: taskInput.deadline,
          memberIds: taskInput.members.map(member => member.userId),
          submitterId: taskInput.submitterId,
        });

        // 4c. Lãnh đạo phải đã ký ĐÚNG formHash server vừa tính (A GĐ6). Kiểm trước khi ghi gì: sai
        // thì ném lỗi, transaction rollback, không còn dấu vết nào.
        const verifiedSignature = await assertValidActionSignature({
          actorId: leader.id,
          taskId: taskInput.id,
          action: 'create',
          dataHash: computedFormHash,
          signature: taskInput.signature,
        });

        // 4d. Ghi nhiệm vụ, thành viên, rồi gắn file vào nhiệm vụ.
        await insertTask(connection, {
          id: taskInput.id,
          leaderId: leader.id,
          submitterId: taskInput.submitterId,
          classification: taskInput.classification,
          encTitle: taskInput.encTitle,
          encDescription: taskInput.encDescription,
          formHash: computedFormHash,
          leaderKeyWrap: taskInput.leaderKeyWrap,
          deadline: new Date(taskInput.deadline * 1000), // giây -> mili giây cho đối tượng Date
        });
        for (const member of taskInput.members) {
          await insertTaskMember(connection, {
            taskId: taskInput.id,
            userId: member.userId,
            keyWrap: member.keyWrap,
          });
        }
        for (const attachmentId of taskInput.attachmentIds) {
          await attachToTask(connection, { attachmentId, taskId: taskInput.id });
        }

        // 4e. Dòng nhật ký đầu tiên của nhiệm vụ (T1), kèm formHash và chữ ký của Lãnh đạo: sau này ai
        // nghi form giao bị sửa trong database thì tính lại hash và so với dòng này.
        createEvent = await insertTaskEvent(connection, {
          taskId: taskInput.id,
          action: 'create',
          actorId: leader.id,
          dataHash: computedFormHash,
          signature: verifiedSignature,
        });

        return computedFormHash;
      });
    } catch (error) {
      // id do trình duyệt sinh nên có thể trùng (gửi lại 2 lần, hoặc cố ý đoán id của nhiệm vụ
      // khác). Khóa chính của bảng tasks chặn lại; báo 409 thay vì lỗi 500 khó hiểu.
      if (error.code === 'ER_DUP_ENTRY') {
        throw httpError(409, 'TASK_ID_TAKEN', 'Mã nhiệm vụ đã tồn tại.');
      }
      throw error;
    }

    // Bước 5: báo các thành viên có việc mới (SAU khi đã COMMIT), rồi trả kết quả.
    await notifyParticipantsSafely(taskInput.id, 'create', INITIAL_TASK_STATUS);
    const receipt = await issueEventReceipt(createEvent, {
      taskId: taskInput.id,
      action: 'create',
      actorId: leader.id,
      dataHash: formHash,
    });
    res.status(201).json({ id: taskInput.id, status: INITIAL_TASK_STATUS, formHash, receipt });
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

    // Lọc quyền bằng SQL ngay trong database: Lãnh đạo chỉ lấy việc mình tạo, Nhân viên chỉ lấy việc
    // mình là thành viên và đủ cấp mật. Không bao giờ tải hết nhiệm vụ rồi mới lọc.
    const { taskRows, total } =
      viewer.role === ROLE.LEADER
        ? await listTasksForLeader({ leaderId: viewer.id, status, page })
        : await listTasksForStaff({ userId: viewer.id, clearance: viewer.clearance, status, page });

    const items = taskRows.map(taskRow => {
      const keyWrap = taskRow.key_wrap; // khóa của chính người xem, để giải mã tiêu đề
      if (seesOnlyClosedSummary(viewer, taskRow)) {
        return { ...toClosedSummaryResponse(taskRow), keyWrap };
      }
      return {
        id: taskRow.id,
        encTitle: taskRow.enc_title,
        status: taskRow.status,
        classification: taskRow.classification,
        deadline: taskRow.deadline,
        hasFeedback: Boolean(taskRow.has_feedback),
        reworkCount: taskRow.rework_count,
        createdAt: taskRow.created_at,
        closedAt: taskRow.closed_at,
        keyWrap,
      };
    });

    res.json({ items, total, page, pageSize: TASK_PAGE_SIZE });
  }),
);

// ---------- GET /tasks/:id: xem một nhiệm vụ (M05-R06) ----------
tasksRouter.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const viewer = req.user;

    // Bước 1: kiểm quyền. Không có quyền hay không tồn tại đều là 404 (xem taskNotFound ở trên).
    const task = await loadVisibleTask(viewer, req.params.id);
    const keyWrap = await findCallerKeyWrap(viewer, task);

    // Bước 2: ghi nhật ký TRƯỚC khi trả dữ liệu. logAccess ghi đồng bộ (M02): ghi lỗi thì request
    // lỗi, nên không có chuyện ai đó đọc được nhiệm vụ mật mà không để lại dấu vết.
    await logAccess('TASK_OPENED', { userId: viewer.id, username: viewer.username, targetId: task.id }, req);

    // Bước 3: trả dữ liệu theo đúng mức được xem.
    if (seesOnlyClosedSummary(viewer, task)) {
      return res.json({ ...toClosedSummaryResponse(task), keyWrap });
    }

    const feedbackRows = await findTaskFeedbacks(task.id);
    const attachmentRows = await findTaskAttachments(task.id); // file của form giao (GĐ8)
    // Khóa công khai của Lãnh đạo: Người nộp cần nó để mã hóa bài nộp cho riêng Lãnh đạo (R-ACL-05,
    // ECIES). Khóa công khai thì ai biết cũng không sao; giao diện hiện dấu vân tay để Nhân viên đối
    // chiếu trực tiếp với Lãnh đạo, phòng server bị chiếm tráo khóa của kẻ gian vào đây.
    const leaderKeys = await findKeys(task.leader_id);
    res.json({
      ...toTaskResponse(task),
      memberIds: task.memberIds, // chỉ id thành viên, KHÔNG kèm keyWrap của họ
      keyWrap,
      leaderPublicKey: leaderKeys?.public_key ?? null,
      attachments: attachmentRows.map(attachmentRow => ({
        id: attachmentRow.id, // tải bằng GET /attachments/:id
        sha256: attachmentRow.sha256,
        sizeBytes: attachmentRow.size_bytes,
        encMeta: attachmentRow.enc_meta, // tên gốc, kiểu file, khóa file: vẫn là bản mã
      })),
      feedbacks: feedbackRows.map(feedbackRow => ({
        id: feedbackRow.id,
        userId: feedbackRow.user_id,
        encReason: feedbackRow.enc_reason, // bản mã bằng khóa nhiệm vụ
        reasonHash: feedbackRow.reason_hash,
        createdAt: feedbackRow.created_at,
      })),
    });
  }),
);

// ---------- GET /tasks/:id/submissions: Lãnh đạo xem mọi phiên bản bài nộp (M05-R08) ----------
tasksRouter.get(
  '/:id/submissions',
  asyncHandler(async (req, res) => {
    const viewer = req.user;
    const task = await loadVisibleTask(viewer, req.params.id);

    // Thành viên (kể cả Người nộp) cũng nhận 404 như người ngoài: số phiên bản và thời điểm nộp là
    // thông tin chỉ dành cho Lãnh đạo (xem canViewSubmissions trong policy.js).
    if (!canViewSubmissions(viewer, task)) {
      throw httpError(404, 'NOT_FOUND', 'Không tìm thấy.');
    }

    // Ghi nhật ký TRƯỚC khi trả dữ liệu, giống TASK_OPENED: mở bài nộp là thao tác nhạy cảm, phải để
    // lại dấu vết ai mở, lúc nào.
    await logAccess(
      'SUBMISSION_OPENED',
      { userId: viewer.id, username: viewer.username, targetId: task.id },
      req,
    );

    const submissionRows = await findSubmissions(task.id);
    const items = [];
    for (const submissionRow of submissionRows) {
      const attachmentRows = await findSubmissionAttachments(submissionRow.id);
      items.push({
        id: submissionRow.id,
        version: submissionRow.version,
        encContent: submissionRow.enc_content, // bản mã ECIES, chỉ khóa bí mật của Lãnh đạo mở được
        submissionHash: submissionRow.content_hash, // đối chiếu được với nhật ký task_events (US-22)
        createdAt: submissionRow.created_at,
        attachments: attachmentRows.map(attachmentRow => ({
          id: attachmentRow.id,
          sha256: attachmentRow.sha256,
          sizeBytes: attachmentRow.size_bytes,
          encMeta: attachmentRow.enc_meta,
        })),
      });
    }

    res.json({ items });
  }),
);

// Các API hành động trên một nhiệm vụ (/tasks/:id/accept, /feedback, /submissions, /rework,
// /complete, /cancel, /history). Đặt ở file riêng cho dễ đọc; vẫn nằm dưới /api/v1/tasks và vẫn qua
// requireAuth ở đầu file này.
tasksRouter.use(taskActionsRouter);
