// policy.js: MỌI quy tắc "ai được xem / làm gì với nhiệm vụ nào" nằm ở file này (M05-R02).
//
// Vì sao gom về một file:
//   Nhiệm vụ được đọc từ nhiều nơi: API REST (file routes/tasks.js), xác nhận giao dịch blockchain
//   (M04), phòng chat WebSocket (M08). Nếu mỗi nơi tự viết điều kiện "có được xem không" thì sớm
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
//          viên. Dùng findTaskForPolicy() ở db/tasks.js để lấy đúng dạng này.
import { ROLE, TASK_STATUS, isClosed } from '@taskledger/shared';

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
 *   Ngoài ra Nhân viên chưa thấy nhiệm vụ PENDING_CHAIN: nhiệm vụ đó chưa được blockchain xác nhận,
 *   có thể bị bỏ dở, nên coi như chưa được giao (BR-09).
 */
export function canViewTask(user, task) {
  if (user.role === ROLE.ADMIN) return false;
  if (user.role === ROLE.LEADER) return isLeaderOfTask(user, task);

  return (
    isMemberOfTask(user, task) &&
    user.clearance >= task.classification &&
    task.status !== TASK_STATUS.PENDING_CHAIN
  );
}

/**
 * Nhiệm vụ đã kết thúc (Hoàn thành hoặc Đã hủy) thì Nhân viên chỉ còn thấy tiêu đề, trạng thái, ngày
 * kết thúc (BR-07). Nội dung đầy đủ và các form chỉ còn trong kho của Lãnh đạo.
 */
export function seesOnlyClosedSummary(user, task) {
  return user.role === ROLE.STAFF && isClosed(task.status);
}
