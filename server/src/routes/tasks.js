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
// GĐ2 (bản này) đã vá:
//   - SQL chuyển sang db/tasks.js, db/attachments.js.
//   - Kiểm tra body bằng schema zod (tasks/schemas.js) và kiểm tra thành viên trong database.
//   - Ghi nhiều bảng trong MỘT transaction: lỗi giữa chừng thì rollback, không còn dữ liệu dở dang.
//   - Server tự tính formHash, trả tham số gọi contract.
// CÒN THIẾU, GĐ3 sẽ sửa:
//   - Ai đăng nhập cũng xem được MỌI nhiệm vụ chỉ cần biết id (lỗ hổng IDOR).
//   - GET trả keyWrap của mọi thành viên, đáng lẽ chỉ của người gọi.
import { Router } from 'express';
import { ROLE, TASK_STATUS, computeFormHash } from '@taskledger/shared';
import { requireAuth, requireRole, asyncHandler, httpError } from '../auth/index.js';
import { withTransaction } from '../db/pool.js';
import { insertTask, insertTaskMember, findTaskById, findTaskMembers } from '../db/tasks.js';
import { lockUnusedTaskFormAttachment, attachToTask } from '../db/attachments.js';
import { findTaskMemberCandidate } from '../db/users.js';
import { createTaskSchema, MIN_DEADLINE_AHEAD_SECONDS } from '../tasks/schemas.js';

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
    createdAt: taskRow.created_at,
  };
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

// ---------- GET /tasks/:id: xem một nhiệm vụ ----------
tasksRouter.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const taskId = req.params.id;

    const taskRow = await findTaskById(taskId);
    if (!taskRow) {
      throw httpError(404, 'NOT_FOUND', 'Không tìm thấy nhiệm vụ.');
    }

    // VẪN CHƯA KIỂM TRA QUYỀN: ai đăng nhập cũng đọc được nhiệm vụ này (lỗ hổng IDOR). GĐ3 thêm
    // policy.js: không có quyền thì trả 404 như thể nhiệm vụ không tồn tại.
    const memberRows = await findTaskMembers(taskId);

    res.json({
      ...toTaskResponse(taskRow),
      members: memberRows.map(memberRow => ({
        userId: memberRow.user_id,
        keyWrap: memberRow.key_wrap, // GĐ3: chỉ trả keyWrap của chính người gọi
      })),
    });
  }),
);
