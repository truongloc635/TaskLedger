// Điểm nối giữa M02 và các gói làm sau (M02-R12, R13). Hàm của gói nào CHƯA xong thì vẫn là HÀM
// GIẢ để M02 chạy độc lập; gói nào xong thì thay đúng hàm của mình bằng bản thật, giữ nguyên chữ ký:
//
//   M05  findOpenTasksAbove(userId, level) → [{ id, classification, status }]   (ĐÃ CÓ BẢN THẬT)
//        Nhiệm vụ chưa kết thúc mà người này đang tham gia (thành viên hoặc Lãnh đạo tạo ra) và có
//        cấp mật CAO HƠN level. Có kết quả thì không được hạ cấp mật (409).
//        Không trả tiêu đề: tiêu đề là bản mã, Quản trị viên không có khóa để đọc (R-ACL-06). Id và
//        cấp mật đủ để Quản trị viên báo Lãnh đạo xử lý nhiệm vụ đó.
//   M08  disconnectUser(userId) → đóng mọi kết nối WebSocket đang mở của người này. (ĐÃ CÓ BẢN THẬT)
//   M08  computeChatDigest(taskId) → { chatDigest, chatCount }: khóa phòng chat (không nhận tin mới)
//        rồi tính dấu vân tay của toàn bộ cuộc chat theo mục 8. Chưa có tin nào thì chatDigest là
//        32 byte 0. M05 gọi trước khi Lãnh đạo Hoàn thành hoặc Hủy nhiệm vụ.
//   M08  unlockChat(taskId) → mở lại phòng chat đã khóa khi việc đóng nhiệm vụ thất bại.
//   M08  purgeChat(connection, taskId) → xóa VĨNH VIỄN mọi tin nhắn của nhiệm vụ (BR-06). Nhận
//        connection để chạy trong CÙNG transaction với việc đóng nhiệm vụ: đóng lỗi thì chat còn nguyên.
//   M08  broadcastToTask(taskId, message) → gửi realtime tới mọi người đang mở phòng của nhiệm vụ.
//   M08  notifyUser(userId, notification) → gửi thông báo cho một người, trên mọi tab đang mở.
//   M08  broadcastToAdmins(message) → gửi tới mọi kết nối của Quản trị viên (M09 dùng).
//   Mọi hàm M08 ở trên ĐÃ CÓ BẢN THẬT (GĐ6, GĐ7). lockRoom, unlockRoom nằm ở task/infra/realtime/rooms.js.
//
// Bản tập trung (A GĐ1) đã bỏ hai hàm blockchain syncMember (ghi vai trò lên contract) và
// fundWalletForGas (nạp gas cho ví): vai trò, cấp mật giờ chỉ nằm trong database.
//
// Route gọi qua object này (integrations.notifyUser(...)), không import thẳng từng hàm, nên test
// thay được bằng hàm giả có ghi lại lời gọi.
//
// GĐ1c microservice: các hàm thật giờ nằm trong task/infra. GĐ1d bỏ hẳn file này (identity gọi qua
// task/index.js, task gọi thẳng infra/realtime qua wiring).
import { findOpenTasksAbove } from '../task/infra/mysql/taskRepository.js';
import { notifyUser, disconnectUser, broadcastToAdmins } from '../task/infra/realtime/connections.js';
import { broadcastToRoom, unlockRoom } from '../task/infra/realtime/rooms.js';
import { computeChatDigest, purgeChat } from '../task/infra/realtime/chatClosing.js';

export const integrations = {
  findOpenTasksAbove,
  disconnectUser,
  computeChatDigest,
  purgeChat,
  unlockChat: unlockRoom,
  broadcastToTask: broadcastToRoom,
  notifyUser,
  broadcastToAdmins,
};
