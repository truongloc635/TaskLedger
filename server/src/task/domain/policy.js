// policy.js (task/domain): MỌI quy tắc "ai được xem / làm gì với nhiệm vụ nào" nằm ở file này (M05-R02).
//
// Vì sao gom về một file:
//   Nhiệm vụ được đọc từ nhiều nơi: API REST, các hành động đổi trạng thái (application/
//   taskActionRunner.js), phòng chat WebSocket (M08). Nếu mỗi nơi tự viết điều kiện "có được xem không" thì sớm
//   muộn sẽ có một nơi viết thiếu, ví dụ chat quên kiểm cấp mật, và kẻ tấn công đi đường đó. Một
//   file duy nhất thì sửa một chỗ là mọi nơi cùng đúng, và thầy hỏi "quyền kiểm ở đâu" chỉ cần
//   mở đúng file này.
//
// Các hàm ở đây là hàm THUẦN: chỉ nhận dữ liệu và trả true/false, không gọi database, không biết
// gì về HTTP. Nhờ vậy test được không cần MySQL, và M08 dùng lại được trong WebSocket.
//
// Dữ liệu đầu vào:
//   user = req.user của M02: { id, role, clearance, ... }
//   task = một dòng bảng tasks (leader_id, classification, status...) KÈM memberIds: mảng id thành
//          viên. Dùng findTaskForPolicy() ở infra/mysql/taskRepository.js để lấy đúng dạng này.
import {
  ROLE,
  isClosed,
  TASK_ACTION_RULES,
  isActionAllowedInStatus,
  isActorOf,
  roleInTask,
} from '@taskledger/shared';

const isLeaderOfTask = (user, task) => user.role === ROLE.LEADER && task.leader_id === user.id;

const isMemberOfTask = (user, task) => user.role === ROLE.STAFF && task.memberIds.includes(user.id);

/**
 * Người dùng có được XEM nhiệm vụ này không.
 *
 * - Quản trị viên: KHÔNG BAO GIỜ (R-ACL-06). Quản trị viên quản lý tài khoản, không tham gia
 *   nghiệp vụ. Thêm nữa, họ không có khóa giải mã nào nên có xem cũng chỉ thấy bản mã.
 * - Lãnh đạo: chỉ nhiệm vụ DO MÌNH TẠO (R-ACL-02). Lãnh đạo B không xem được việc của Lãnh đạo A,
 *   dù cùng vai trò.
 * - Nhân viên: phải thỏa CẢ HAI điều kiện (R-ACL-01):
 *     (a) là thành viên của nhiệm vụ, VÀ
 *     (b) cấp mật hiện tại >= cấp mật nhiệm vụ.
 *   Vì sao cần (b) dù lúc giao đã kiểm: sau khi giao, Quản trị viên vẫn có thể hạ cấp mật của người
 *   này. Kiểm lại MỖI LẦN xem thì quyền mất là mất ngay, không phải chờ ai dọn danh sách thành viên.
 */
export function canViewTask(user, task) {
  if (user.role === ROLE.ADMIN) return false;
  if (user.role === ROLE.LEADER) return isLeaderOfTask(user, task);

  return isMemberOfTask(user, task) && user.clearance >= task.classification;
}

/**
 * Nhiệm vụ đã kết thúc (Hoàn thành hoặc Đã hủy) thì Nhân viên chỉ còn thấy tiêu đề, trạng thái, ngày
 * kết thúc (BR-07). Nội dung đầy đủ và các form chỉ còn trong kho của Lãnh đạo.
 */
export function seesOnlyClosedSummary(user, task) {
  return user.role === ROLE.STAFF && isClosed(task.status);
}

// ---------- Ai được LÀM gì, ở trạng thái nào (M05-R02, bảng T2 đến T7) ----------
//
// Bảng luật nằm ở shared/src/taskStateMachine.js (A GĐ4) để trình duyệt dùng CÙNG bảng mà ẩn hiện nút.
// File này chỉ thêm phần riêng của server: đối chiếu với req.user và dòng tasks trong database.
// Bảng được dùng HAI lần cho mỗi hành động (application/taskActionRunner.js): lần đầu để báo lỗi sớm, lần hai
// sau khi đã khóa dòng nhiệm vụ trong transaction, để không ai chen vào giữa.
export { TASK_ACTION_RULES };

/** Người dùng có đúng VAI trong nhiệm vụ để làm hành động này không (chưa xét trạng thái). */
export function isActorFor(user, task, action) {
  if (!TASK_ACTION_RULES[action] || !canViewTask(user, task)) return false;
  // Thêm điều kiện vai trò hệ thống: Lãnh đạo của nhiệm vụ phải có role LEADER, thành viên phải là
  // STAFF. Bảng chung chỉ biết id; phần "role" là dữ liệu tài khoản chỉ server mới tin được.
  const role = roleInTask({
    userId: user.id,
    leaderId: task.leader_id,
    submitterId: task.submitter_id,
    memberIds: task.memberIds,
  });
  return isActorOf(
    {
      isLeader: role.isLeader && isLeaderOfTask(user, task),
      isMember: role.isMember && isMemberOfTask(user, task),
      isSubmitter: role.isSubmitter && isMemberOfTask(user, task),
    },
    action,
  );
}

/** Trạng thái hiện tại của nhiệm vụ có cho phép hành động này không. */
export function isAllowedInStatus(task, action) {
  return isActionAllowedInStatus(task.status, action);
}

/**
 * Được làm hành động này không = đúng vai VÀ đúng trạng thái. Tách được hai ý trên để route báo lỗi
 * rõ ràng ("bạn không phải người nộp" khác với "nhiệm vụ đã nộp rồi"), còn M08 chỉ cần hỏi gộp.
 */
export function canActOnTask(user, task, action) {
  return isActorFor(user, task, action) && isAllowedInStatus(task, action);
}

// ---------- Ai được xem bài nộp (M05-R08) ----------

/**
 * Chỉ Lãnh đạo của nhiệm vụ được xem danh sách bài nộp. Các thành viên khác, kể cả Người nộp, đều
 * không: bài nộp mã hóa bằng khóa công khai của Lãnh đạo nên có lấy được cũng không đọc được
 * (R-ACL-05). Server vẫn chặn, để ngay cả "có bao nhiêu phiên bản, nộp lúc nào" cũng không lộ ra.
 * Đây là phòng thủ HAI LỚP: mật mã chặn đọc nội dung, kiểm quyền chặn lấy dữ liệu.
 */
export function canViewSubmissions(user, task) {
  return isLeaderOfTask(user, task);
}
