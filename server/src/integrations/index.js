// Điểm nối giữa M02 và các gói làm sau (M02-R12, R13). Hàm của gói nào CHƯA xong thì vẫn là HÀM
// GIẢ để M02 chạy độc lập; gói nào xong thì thay đúng hàm của mình bằng bản thật, giữ nguyên chữ ký:
//
//   M05  findOpenTasksAbove(userId, level) → [{ id, classification, status }]   (ĐÃ CÓ BẢN THẬT)
//        Nhiệm vụ chưa kết thúc mà người này đang tham gia (thành viên hoặc Lãnh đạo tạo ra) và có
//        cấp mật CAO HƠN level. Có kết quả thì không được hạ cấp mật (409).
//        Không trả tiêu đề: tiêu đề là bản mã, Quản trị viên không có khóa để đọc (R-ACL-06). Id và
//        cấp mật đủ để Quản trị viên báo Lãnh đạo xử lý nhiệm vụ đó.
//   M04  syncMember(userId)     → đồng bộ vai trò, cấp mật, trạng thái lên contract (setMember)
//                                 nếu người này đã liên kết ví.
//   M08  disconnectUser(userId) → đóng mọi kết nối WebSocket đang mở của người này.
//
// Route gọi qua object này (integrations.syncMember(...)), không import thẳng từng hàm, nên test
// thay được bằng hàm giả có ghi lại lời gọi.
import { findOpenTasksAbove } from '../db/tasks.js';

export const integrations = {
  findOpenTasksAbove,
  async syncMember(_userId) {
    // TODO M04
  },
  async disconnectUser(_userId) {
    // TODO M08
  },
};
