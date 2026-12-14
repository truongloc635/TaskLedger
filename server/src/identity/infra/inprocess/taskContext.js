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
// Tạm thời đi qua integrations/index.js (GĐ1d sẽ bỏ file đó). Đọc integrations.X LÚC GỌI, không chép
// hàm ra lúc nạp module, để test vẫn thay được bằng hàm giả như trước.
import { integrations } from '../../../integrations/index.js';

export const taskContext = {
  findOpenTasksAbove: (userId, level) => integrations.findOpenTasksAbove(userId, level),
  disconnectUser: userId => integrations.disconnectUser(userId),
};
