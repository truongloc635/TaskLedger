// Adapter của port TaskContext (application/port/ports.js): identity cần hỏi phần NHIỆM VỤ hai việc.
//   findOpenTasksAbove(userId, level): người này còn trong nhiệm vụ chưa đóng có cấp mật cao hơn level?
//                                      (không cho hạ cấp mật, M02-R12)
//   disconnectUser(userId):            đóng mọi kết nối chat đang mở của người này (M02-R13)
//
// "inprocess": phần nhiệm vụ đang chạy CHUNG process, nên chỉ cần gọi hàm. Đây là chỗ DUY NHẤT trong
// identity/ được phép import code của phần khác (ESLint cho phép riêng thư mục này). Khi tách thành
// identity-service (GĐ2), file này được thay bằng adapter gọi HTTP sang task-service; lớp application
// không phải sửa gì.
//
// Vì sao import() LÚC GỌI thay cho import tĩnh ở đầu file: phần nhiệm vụ cũng import identity (để lấy
// requireAuth cho router của nó). Import tĩnh hai chiều là VÒNG import: khi nạp app, task/index.js chạy
// trước lúc identity/index.js nạp xong, router nhiệm vụ gọi tasksRouter.use(requireAuth) mà requireAuth
// chưa có giá trị -> ReferenceError. import() chỉ chạy khi có lời gọi (lúc đó mọi module đã nạp xong),
// và trả Promise, đúng dáng một lời gọi sang service khác: GĐ2 thay bằng fetch() là vừa.
const loadTaskModule = () => import('../../../task/index.js');

/**
 * Là một object có hàm gọi lúc chạy: test thay được taskContext.findOpenTasksAbove bằng hàm giả.
 * @type {import('../../application/port/ports.js').TaskContext}
 */
export const taskContext = {
  async findOpenTasksAbove(userId, level) {
    const { identityHooks } = await loadTaskModule();
    return identityHooks.findOpenTasksAbove(userId, level);
  },
  async disconnectUser(userId) {
    const { identityHooks } = await loadTaskModule();
    identityHooks.disconnectUser(userId);
  },
};
