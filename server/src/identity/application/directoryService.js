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

    /**
     * Tên hiển thị của nhiều người (tên người gửi chat, người làm trong nhật ký, người trong phòng).
     * @returns {Promise<Map<string, string>>} id -> tên; người không còn tài khoản thì không có trong Map
     */
    async findDisplayNames(userIds) {
      const rows = await users.findDisplayNames([...new Set(userIds)]);
      return new Map(rows.map(row => [row.id, row.display_name]));
    },

    /**
     * Lịch sử khóa ký của nhiều người.
     * @returns {Promise<Map<string, { current: object|null, retired: { signingPublicKey: object|null, retiredAt: Date }[] }>>}
     *          retired xếp theo thời điểm thôi dùng, cũ trước
     */
    /**
     * Phần công khai của nhiều tài khoản cho bản sao IPFS (A GĐ2 bản sao): không có bí mật nào (xem
     * userRepository.findReplicaProfiles).
     * @returns {Promise<{ userRows: object[], retiredRows: object[] }>}
     */
    findReplicaProfiles: userIds => users.findReplicaProfiles([...new Set(userIds)].sort()),

    async findSigningKeyHistory(userIds) {
      const { currentRows, retiredRows } = await users.findSigningKeyHistory([...new Set(userIds)]);
      const historyByUser = new Map(
        currentRows.map(row => [row.id, { current: row.signing_public_key ?? null, retired: [] }]),
      );
      for (const row of retiredRows) {
        // Tài khoản đã bị xóa mà còn khóa cũ: vẫn giữ lịch sử, khóa hiện tại là null
        if (!historyByUser.has(row.user_id)) historyByUser.set(row.user_id, { current: null, retired: [] });
        historyByUser
          .get(row.user_id)
          .retired.push({ signingPublicKey: row.signing_public_key ?? null, retiredAt: row.retired_at });
      }
      return historyByUser;
    },
  };
}
