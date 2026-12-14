// Handler vào và rời phòng chat (gói M08-R05).
import { isClosed } from '@taskledger/shared';
import { canViewTask } from '../../policy.js';
import { findTaskForPolicy, findTaskParticipants } from '../../db/tasks.js';
import { directoryService } from '../../identity/index.js';
import { joinRoom, leaveRoom } from '../rooms.js';
import { sendJson, sendError } from '../connections.js';

/**
 * room.join: chỉ người XEM ĐƯỢC nhiệm vụ mới vào được phòng.
 *
 * - Dùng lại canViewTask của M05 (policy.js), không tự viết điều kiện riêng: REST và chat cùng một
 *   quy tắc, sửa một chỗ là cả hai đúng. Nếu chat tự viết lại, sớm muộn sẽ quên kiểm cấp mật.
 * - Đọc lại user từ database MỖI LẦN join (không dùng role lưu trong ctx lúc bắt tay): cấp mật,
 *   vai trò hay trạng thái tài khoản có thể vừa bị Quản trị viên đổi.
 * - Không tồn tại hay không có quyền đều trả CÙNG một lỗi, như 404 của REST (chống IDOR): kẻ dò
 *   taskId không biết nhiệm vụ đó có thật hay không.
 * - Nhiệm vụ đã kết thúc thì không vào được: chat đã bị xóa (BR-06), phòng không còn hoạt động.
 */
export async function handleRoomJoin(ctx, message, webSocket) {
  const [task, user] = await Promise.all([
    findTaskForPolicy(message.taskId),
    directoryService.findAccessProfile(ctx.userId),
  ]);
  const canJoin = task && user && user.status === 'ACTIVE' && canViewTask(user, task);
  if (!canJoin) return sendError(webSocket, 'ROOM_NOT_FOUND', 'Không tìm thấy nhiệm vụ.');

  if (isClosed(task.status)) {
    return sendError(webSocket, 'TASK_CLOSED', 'Nhiệm vụ đã kết thúc, phòng chat đã đóng.');
  }

  joinRoom(task.id, webSocket);
  const participants = await findTaskParticipants(task.id);
  sendJson(webSocket, { type: 'room.joined', taskId: task.id, members: participants });
}

/** room.leave: rời phòng, không còn nhận tin của nhiệm vụ đó. Chưa join mà rời thì cũng không sao. */
export function handleRoomLeave(_ctx, message, webSocket) {
  leaveRoom(message.taskId, webSocket);
}
