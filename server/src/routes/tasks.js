// Router /api/v1/tasks: API nghiệp vụ nhiệm vụ (gói M05).
//
// Vị trí trong luồng:
//   trình duyệt (M07) mã hóa nội dung bằng thư viện M06
//     -> gọi API ở file này
//     -> server lưu BẢN MÃ vào MySQL
//     -> (các GĐ sau) trả tham số để trình duyệt ghi lên blockchain.
//
// Điều cốt lõi: server KHÔNG BAO GIỜ thấy nội dung thật của nhiệm vụ. Tiêu đề, mô tả đến đây đã là
// bản mã { ct, iv } (khóa nằm ở trình duyệt), nên dù hacker hay Quản trị viên đọc thẳng database
// cũng chỉ thấy chuỗi vô nghĩa (R-ACL-06).
//
// ===== GĐ1: BẢN THÔ =====
// Mục tiêu GĐ1 chỉ là "chạy được": tạo nhiệm vụ và đọc lại được. Các chỗ CỐ Ý CÒN THIẾU, các GĐ
// sau sẽ sửa (ghi rõ ở đây để biết vì sao phải sửa):
//   1. Chưa có transaction: INSERT tasks thành công mà INSERT thành viên lỗi thì còn lại nhiệm vụ
//      "mồ côi" không có thành viên. -> GĐ2
//   2. Chưa kiểm tra kỹ dữ liệu (UUID v4, kích thước bản mã, cấp mật, deadline...). -> GĐ2
//   3. Chưa tính formHash: tạm lưu 32 byte 0. -> GĐ2
//   4. Ai đăng nhập cũng xem được MỌI nhiệm vụ chỉ cần biết id (lỗ hổng IDOR). -> GĐ3
//   5. GET trả keyWrap của mọi thành viên, đáng lẽ chỉ của người gọi. -> GĐ3
//   6. SQL viết thẳng trong route, chưa tách sang thư mục db/. -> GĐ2
import { Router } from 'express';
import { ROLE, TASK_STATUS, ZERO_HASH } from '@taskledger/shared';
import { requireAuth, requireRole, asyncHandler, httpError } from '../auth/index.js';
import { query } from '../db/pool.js';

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
    deadline: taskRow.deadline,
    status: taskRow.status,
    createdAt: taskRow.created_at,
  };
}

// ---------- POST /tasks: Lãnh đạo tạo nhiệm vụ ----------
//
// Body (bản thô):
// {
//   id,              UUID do TRÌNH DUYỆT sinh, không phải server. Vì sao: khóa nhiệm vụ được bọc
//                    kèm taskId ngay trong trình duyệt, TRƯỚC khi gửi lên đây (M05-R01).
//   classification,  cấp mật 1 (Mật), 2 (Tối mật), 3 (Tuyệt mật)
//   encTitle, encDescription,   bản mã { ct, iv }
//   deadline,        thời điểm hết hạn, dạng chuỗi ISO
//   submitterId,     người nộp bài, phải là một trong các thành viên
//   leaderKeyWrap,   khóa nhiệm vụ bọc cho chính Lãnh đạo, để Lãnh đạo mở lại được
//   members: [{ userId, keyWrap }]   khóa nhiệm vụ bọc riêng cho từng thành viên
// }
//
// Chỉ Lãnh đạo được giao nhiệm vụ (bảng phân quyền mục 2). Nhân viên, Quản trị viên nhận 403.
tasksRouter.post(
  '/',
  requireRole(ROLE.LEADER),
  asyncHandler(async (req, res) => {
    const {
      id: taskId,
      classification,
      encTitle,
      encDescription,
      deadline,
      submitterId,
      leaderKeyWrap,
      members,
    } = req.body ?? {};

    // Kiểm tra TỐI THIỂU để không ghi rác vào database. GĐ2 thay bằng schema zod đầy đủ.
    if (!taskId || !encTitle || !encDescription || !deadline || !submitterId || !leaderKeyWrap) {
      throw httpError(400, 'VALIDATION', 'Thiếu thông tin nhiệm vụ.');
    }
    if (!Array.isArray(members) || members.length === 0) {
      throw httpError(400, 'VALIDATION', 'Nhiệm vụ phải có ít nhất một thành viên.');
    }

    const leaderId = req.user.id; // lấy từ PHIÊN đăng nhập, không lấy từ body: không ai mạo danh được

    // Nhiệm vụ mới luôn ở trạng thái PENDING_CHAIN ("chờ blockchain xác nhận"). Vì sao không phải
    // ASSIGNED ngay: blockchain là nguồn sự thật (BR-09). Chỉ khi giao dịch createTask trên chain
    // thành công thì trạng thái mới được chuyển sang ASSIGNED (GĐ6).
    await query(
      `INSERT INTO tasks (id, leader_id, submitter_id, classification, enc_title, enc_description,
                          form_hash, leader_key_wrap, deadline, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        taskId,
        leaderId,
        submitterId,
        classification,
        JSON.stringify(encTitle), // cột JSON nhận chuỗi JSON
        JSON.stringify(encDescription),
        ZERO_HASH, // TẠM THỜI: GĐ2 sẽ tính formHash thật theo mục 8
        JSON.stringify(leaderKeyWrap),
        new Date(deadline),
        TASK_STATUS.PENDING_CHAIN,
      ],
    );

    // Mỗi thành viên một dòng trong task_members, kèm khóa nhiệm vụ đã bọc RIÊNG cho người đó
    // (bọc bằng khóa công khai của họ), nên mỗi người chỉ mở được bằng khóa bí mật của chính mình.
    for (const member of members) {
      await query('INSERT INTO task_members (task_id, user_id, key_wrap) VALUES (?, ?, ?)', [
        taskId,
        member.userId,
        JSON.stringify(member.keyWrap),
      ]);
    }

    res.status(201).json({ id: taskId, status: TASK_STATUS.PENDING_CHAIN });
  }),
);

// ---------- GET /tasks/:id: xem một nhiệm vụ ----------
tasksRouter.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const taskId = req.params.id;

    // Dấu ? : giá trị taskId được gửi RIÊNG cho MySQL, không ghép vào câu lệnh, nên chuỗi kiểu
    // "' OR 1=1 --" chỉ là một id lạ, không thành lệnh SQL (chống SQL injection, M05-R13).
    const taskRows = await query('SELECT * FROM tasks WHERE id = ?', [taskId]);
    const taskRow = taskRows[0];
    if (!taskRow) {
      throw httpError(404, 'NOT_FOUND', 'Không tìm thấy nhiệm vụ.');
    }

    // GĐ1 CHƯA KIỂM TRA QUYỀN: ai đăng nhập cũng đọc được nhiệm vụ này (lỗ hổng IDOR). GĐ3 thêm
    // policy.js: không có quyền thì trả 404 như thể nhiệm vụ không tồn tại.
    const memberRows = await query('SELECT user_id, key_wrap FROM task_members WHERE task_id = ?', [taskId]);

    res.json({
      ...toTaskResponse(taskRow),
      members: memberRows.map(memberRow => ({
        userId: memberRow.user_id,
        keyWrap: memberRow.key_wrap, // GĐ3: chỉ trả keyWrap của chính người gọi
      })),
    });
  }),
);
