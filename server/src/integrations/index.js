// Điểm nối giữa M02 và các gói làm sau (M02-R12, R13). Hiện là HÀM GIẢ để M02 chạy độc lập.
// Gói nào xong thì thay đúng hàm của mình bằng bản thật, giữ nguyên chữ ký:
//
//   M05  findOpenTasksAbove(userId, level) → [{ id, title, classification }]
//        Nhiệm vụ chưa đóng mà người này đang tham gia và có cấp mật CAO HƠN level.
//        Có kết quả thì không được hạ cấp mật (409).
//   M04  syncMember(userId)     → đồng bộ vai trò, cấp mật, trạng thái lên contract (setMember)
//                                 nếu người này đã liên kết ví.
//   M08  disconnectUser(userId) → đóng mọi kết nối WebSocket đang mở của người này.
//
// Route gọi qua object này (integrations.syncMember(...)), không import thẳng từng hàm, nên test
// thay được bằng hàm giả có ghi lại lời gọi.
export const integrations = {
  async findOpenTasksAbove(_userId, _level) {
    return []; // TODO M05
  },
  async syncMember(_userId) {
    // TODO M04
  },
  async disconnectUser(_userId) {
    // TODO M08
  },
};
