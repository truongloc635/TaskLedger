// Danh bạ người dùng cho các phần KHÁC của hệ thống (identity/application).
//
// Phần nhiệm vụ cần biết vài điều về người dùng: ai đủ cấp mật để giao việc, khóa công khai của họ...
// Nó hỏi qua các hàm ở đây (được xuất ra ở identity/index.js), không tự SELECT bảng users. Đến GĐ2,
// các hàm này trở thành API nội bộ của identity-service.
//
// Chỉ trả đúng các cột cần, không bao giờ có password_hash, bí mật 2FA.

/** @param {{ users: import('./port/ports.js').UserRepository }} deps */
export function makeDirectoryService({ users }) {
  return {
    /** Nhân viên đủ cấp mật, đang hoạt động, đã có khóa: để Lãnh đạo chọn khi giao việc (M05-R03). */
    listStaffForAssignment: minClearance => users.listStaffForAssignment(minClearance),

    /** Vai trò, trạng thái, cấp mật, đã có khóa chưa: để quyết định ai được làm thành viên nhiệm vụ. */
    findTaskMemberCandidate: userId => users.findTaskMemberCandidate(userId),

    /** Vai trò, cấp mật, trạng thái hiện tại: để kiểm quyền vào phòng chat của nhiệm vụ. */
    findAccessProfile: userId => users.findAccessProfile(userId),

    /** Hai khóa công khai đang dùng của một người. */
    findKeys: userId => users.findKeys(userId),
  };
}
