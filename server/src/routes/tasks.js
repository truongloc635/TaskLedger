// Router /api/v1/tasks: API nghiệp vụ nhiệm vụ (gói M05).
//
// Vị trí trong luồng:
//   trình duyệt (M07) mã hóa nội dung bằng thư viện M06
//     -> gọi API ở file này
//     -> server kiểm tra, lưu BẢN MÃ vào MySQL, tự tính formHash
//     -> trả tham số để trình duyệt gọi createTask trên blockchain qua MetaMask.
//
// Điều cốt lõi: server KHÔNG BAO GIỜ thấy nội dung thật của nhiệm vụ. Tiêu đề, mô tả đến đây đã là
// bản mã { ct, iv } (khóa nằm ở trình duyệt), nên dù hacker hay Quản trị viên đọc thẳng database
// cũng chỉ thấy chuỗi vô nghĩa (R-ACL-06).
//
// ===== Tiến độ theo giai đoạn =====
// GĐ1: bản thô, tạo và xem được nhiệm vụ.
// GĐ2: tách SQL sang db/, kiểm tra body bằng zod, transaction, server tự tính formHash.
// GĐ3 (bản này) đã vá lỗ hổng IDOR:
//   - Mọi quyền xem đi qua policy.js. Không có quyền thì trả 404 y như nhiệm vụ không tồn tại.
//   - Chỉ trả keyWrap của chính người gọi.
//   - Thêm GET /tasks có danh sách và phân trang; nhiệm vụ đã kết thúc thì Nhân viên chỉ thấy bản tóm tắt.
//   - Mở chi tiết nhiệm vụ thì ghi nhật ký TASK_OPENED.
import { Router } from 'express';
import { ROLE, TASK_STATUS, computeFormHash, isUuidV4 } from '@taskledger/shared';
import { requireAuth, requireRole, asyncHandler, httpError, logAccess } from '../auth/index.js';
import { withTransaction } from '../db/pool.js';
import {
  insertTask,
  insertTaskMember,
  findTaskForPolicy,
  findMemberKeyWrap,
  findTaskFeedbacks,
  listTasksForLeader,
  listTasksForStaff,
  TASK_PAGE_SIZE,
} from '../db/tasks.js';
import { lockUnusedTaskFormAttachment, attachToTask } from '../db/attachments.js';
import { findTaskMemberCandidate } from '../db/users.js';
import { canViewTask, seesOnlyClosedSummary } from '../policy.js';
import { createTaskSchema, listTasksQuerySchema, MIN_DEADLINE_AHEAD_SECONDS } from '../tasks/schemas.js';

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

/**
 * Lỗi trả về khi KHÔNG ĐƯỢC XEM nhiệm vụ, và cũng chính là lỗi khi nhiệm vụ KHÔNG TỒN TẠI.
 *
 * Vì sao trả 404 mà không trả 403 "Không có quyền" (M05-R02): nếu trả 403, kẻ dò thử từng id sẽ
 * phân biệt được "id này có nhiệm vụ, chỉ là tôi không được xem" (403) với "id này trống" (404).
 * Như vậy là đã lộ thông tin: có một nhiệm vụ mật tồn tại, được tạo lúc nào... Trả CÙNG một lỗi cho
 * cả hai trường hợp thì từ bên ngoài không phân biệt được.
 */
const taskNotFound = () => httpError(404, 'NOT_FOUND', 'Không tìm thấy nhiệm vụ.');

/**
 * Lấy nhiệm vụ mà người gọi ĐƯỢC XEM; không được xem hoặc không tồn tại thì ném 404.
 * Các API làm việc trên một nhiệm vụ cụ thể (xem, phản hồi, nộp bài ở GĐ5...) đều bắt đầu bằng hàm
 * này, nên không API nào quên được bước kiểm quyền.
 */
async function loadVisibleTask(user, taskId) {
  // id sai định dạng thì chắc chắn không có nhiệm vụ: trả 404 luôn, khỏi hỏi database.
  if (!isUuidV4(taskId)) throw taskNotFound();

  const task = await findTaskForPolicy(taskId);
  if (!task || !canViewTask(user, task)) throw taskNotFound();
  return task;
}

/** Khóa nhiệm vụ đã bọc cho chính người gọi: Lãnh đạo lấy ở bảng tasks, Nhân viên ở task_members. */
async function findCallerKeyWrap(user, task) {
  if (user.role === ROLE.LEADER) return task.leader_key_wrap;
  return findMemberKeyWrap(task.id, user.id);
}

const nowInSeconds = () => Math.floor(Date.now() / 1000);

/**
 * Kiểm tra TỪNG thành viên trong database (R-ACL-03: "server kiểm tra lại, không tin trình
 * duyệt"). Trình duyệt chỉ gửi userId; vai trò, cấp mật, ví phải lấy từ database, vì đó là dữ liệu
 * do Quản trị viên quản lý, người dùng không sửa được.
 *
 * Một người được làm thành viên khi:
 *   - là Nhân viên (STAFF) đang hoạt động (ACTIVE): không giao việc cho tài khoản bị khóa, vô hiệu;
 *   - đã liên kết ví: mọi hành động trên nhiệm vụ là giao dịch blockchain ký bằng ví (US-04);
 *   - có cấp mật >= cấp mật nhiệm vụ (R-ACL-01): người cấp Mật không được thấy việc Tuyệt mật.
 *
 * @returns {Promise<Map<string, string>>} userId -> địa chỉ ví, dùng để tính formHash
 */
async function checkTaskMembers(members, classification) {
  const walletByUserId = new Map();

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
    if (!candidate.wallet_address) {
      throw httpError(400, 'INVALID_MEMBER', `Thành viên thứ ${memberNumber} chưa liên kết ví.`);
    }
    if (candidate.clearance < classification) {
      throw httpError(400, 'INVALID_MEMBER', `Thành viên thứ ${memberNumber} không đủ cấp mật.`);
    }
    walletByUserId.set(member.userId, candidate.wallet_address);
  }

  return walletByUserId;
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
    if (!leader.wallet) {
      // Lãnh đạo phải ký giao dịch createTask bằng ví; chưa có ví thì tạo xong cũng không lên chain được.
      throw httpError(400, 'WALLET_REQUIRED', 'Bạn cần liên kết ví trước khi giao nhiệm vụ.');
    }
    if (taskInput.classification > leader.clearance) {
      // R-ACL-02: Lãnh đạo cấp Mật không được tạo việc Tuyệt mật, nếu không sẽ "tự nâng quyền" mình.
      throw httpError(400, 'CLASSIFICATION_TOO_HIGH', 'Cấp mật nhiệm vụ không được cao hơn cấp mật của bạn.');
    }
    if (taskInput.deadline < nowInSeconds() + MIN_DEADLINE_AHEAD_SECONDS) {
      throw httpError(400, 'DEADLINE_TOO_SOON', 'Hạn chót phải cách hiện tại ít nhất 1 giờ.');
    }

    // Bước 3: kiểm tra thành viên trong database. Thành viên thứ 3 sai thì dừng ở đây, CHƯA ghi gì.
    const walletByUserId = await checkTaskMembers(taskInput.members, taskInput.classification);

    // Bước 4: ghi vào database trong MỘT transaction.
    // Vì sao cần transaction: tạo một nhiệm vụ là ghi vào 3 bảng (tasks, task_members, attachments).
    // Nếu lệnh thứ 2 lỗi (mất kết nối, vi phạm khóa ngoại...) mà không có transaction thì lệnh thứ
    // nhất vẫn còn đó: một nhiệm vụ "mồ côi" không có thành viên. Có transaction thì hoặc TẤT CẢ
    // được ghi, hoặc KHÔNG GÌ được ghi (rollback), không có trạng thái nửa vời.
    let formHash;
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
        // nếu nhận, kẻ gian gửi hash của nội dung A kèm bản mã của nội dung B; blockchain ghi hash
        // A, database lưu B, và không ai phát hiện. Server tính từ chính bản mã nó lưu thì hash
        // trên chain luôn khớp với thứ đang nằm trong database.
        const computedFormHash = await computeFormHash({
          encTitle: taskInput.encTitle,
          encDescription: taskInput.encDescription,
          attachmentHashes,
          classification: taskInput.classification,
          deadlineSeconds: taskInput.deadline,
          memberWallets: [...walletByUserId.values()],
          submitterWallet: walletByUserId.get(taskInput.submitterId),
        });

        // 4c. Ghi nhiệm vụ, thành viên, rồi gắn file vào nhiệm vụ.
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

    // Bước 5: trả tham số để trình duyệt gọi createTask(formHash, classification, members,
    // submitter, deadline) trên contract qua MetaMask. Trạng thái vẫn là PENDING_CHAIN; chỉ khi
    // giao dịch thành công thì mới thành ASSIGNED (GĐ6, BR-09).
    const memberWallets = [...walletByUserId.values()].map(wallet => wallet.toLowerCase()).sort();
    res.status(201).json({
      id: taskInput.id,
      status: TASK_STATUS.PENDING_CHAIN,
      formHash,
      createTaskArgs: {
        formHash,
        classification: taskInput.classification,
        members: memberWallets,
        submitter: walletByUserId.get(taskInput.submitterId).toLowerCase(),
        deadline: taskInput.deadline,
      },
    });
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
    res.json({
      ...toTaskResponse(task),
      memberIds: task.memberIds, // chỉ id thành viên, KHÔNG kèm keyWrap của họ
      keyWrap,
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
