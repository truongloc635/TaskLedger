// Các bước "mở cửa" dùng chung cho mọi API làm việc trên MỘT nhiệm vụ cụ thể (/tasks/:id/...).
//
// Vì sao tách ra file riêng: API xem nhiệm vụ (routes/tasks.js) và API hành động
// (routes/taskActions.js) đều phải đi qua đúng các bước kiểm này. Viết một lần ở đây thì không file
// nào "quên" một bước, và cách trả lỗi (404, 403, 409) nhất quán ở mọi nơi.
import { ROLE, isUuidV4 } from '@taskledger/shared';
import { httpError } from '../auth/index.js';
import { findTaskForPolicy, findMemberKeyWrap } from '../db/tasks.js';
import { canViewTask, isActorFor, isAllowedInStatus } from '../policy.js';

/**
 * Lỗi trả về khi KHÔNG ĐƯỢC XEM nhiệm vụ, và cũng chính là lỗi khi nhiệm vụ KHÔNG TỒN TẠI.
 *
 * Vì sao trả 404 mà không trả 403 "Không có quyền" (M05-R02): nếu trả 403, kẻ dò thử từng id sẽ
 * phân biệt được "id này có nhiệm vụ, chỉ là tôi không được xem" (403) với "id này trống" (404).
 * Như vậy là đã lộ thông tin: có một nhiệm vụ mật tồn tại, được tạo lúc nào... Trả CÙNG một lỗi cho
 * cả hai trường hợp thì từ bên ngoài không phân biệt được.
 */
export const taskNotFound = () => httpError(404, 'NOT_FOUND', 'Không tìm thấy nhiệm vụ.');

/**
 * Lấy nhiệm vụ mà người gọi ĐƯỢC XEM; không được xem hoặc không tồn tại thì ném 404.
 * Mọi API trên một nhiệm vụ cụ thể đều bắt đầu bằng hàm này, nên không API nào bỏ sót bước kiểm quyền.
 */
export async function loadVisibleTask(user, taskId) {
  // id sai định dạng thì chắc chắn không có nhiệm vụ: trả 404 luôn, khỏi hỏi database.
  if (!isUuidV4(taskId)) throw taskNotFound();

  const task = await findTaskForPolicy(taskId);
  if (!task || !canViewTask(user, task)) throw taskNotFound();
  return task;
}

// Thông báo khi đúng là người trong nhiệm vụ nhưng không đúng vai cho hành động này.
const WRONG_ACTOR_MESSAGES = {
  submitter: 'Chỉ Người nộp của nhiệm vụ được thực hiện thao tác này.',
  member: 'Chỉ thành viên của nhiệm vụ được thực hiện thao tác này.',
  leader: 'Chỉ Lãnh đạo giao nhiệm vụ được thực hiện thao tác này.',
};
const WRONG_ACTOR_MESSAGE_BY_ACTION = {
  accept: WRONG_ACTOR_MESSAGES.submitter,
  submit: WRONG_ACTOR_MESSAGES.submitter,
  feedback: WRONG_ACTOR_MESSAGES.member,
  rework: WRONG_ACTOR_MESSAGES.leader,
  complete: WRONG_ACTOR_MESSAGES.leader,
  cancel: WRONG_ACTOR_MESSAGES.leader,
};

/**
 * Lấy nhiệm vụ để làm một hành động (bảng TASK_ACTION_RULES trong policy.js). Kiểm theo thứ tự:
 *   1. Có được XEM không?              không -> 404 (như loadVisibleTask)
 *   2. Có đúng VAI không?              không -> 403
 *   3. Trạng thái có cho phép không?   không -> 409
 *   4. Người gọi đã có ví chưa?        chưa  -> 400 (mọi hành động là giao dịch ký bằng ví)
 *
 * Vì sao bước 2 được trả 403 dù GĐ3 nói "không có quyền thì trả 404": tới bước 2 thì người gọi ĐÃ
 * được xem nhiệm vụ này (họ là thành viên hoặc Lãnh đạo), tức là đã biết nó tồn tại. Báo 403 không
 * lộ thêm gì, mà giúp họ hiểu vì sao bị từ chối. Quy tắc 404 là để che nhiệm vụ với NGƯỜI NGOÀI.
 *
 * 409 Conflict nghĩa là "yêu cầu đúng, nhưng xung đột với trạng thái hiện tại", ví dụ nộp bài khi
 * nhiệm vụ đã ở trạng thái Đã nộp.
 */
export async function loadTaskForAction(user, taskId, action) {
  const task = await loadVisibleTask(user, taskId);

  if (!isActorFor(user, task, action)) {
    throw httpError(403, 'FORBIDDEN', WRONG_ACTOR_MESSAGE_BY_ACTION[action]);
  }
  if (!isAllowedInStatus(task, action)) {
    throw httpError(409, 'INVALID_STATE', 'Trạng thái hiện tại của nhiệm vụ không cho phép thao tác này.');
  }
  if (!user.wallet) {
    throw httpError(400, 'WALLET_REQUIRED', 'Bạn cần liên kết ví trước khi thao tác trên nhiệm vụ.');
  }
  return task;
}

/** Khóa nhiệm vụ đã bọc cho chính người gọi: Lãnh đạo lấy ở bảng tasks, Nhân viên ở task_members. */
export async function findCallerKeyWrap(user, task) {
  if (user.role === ROLE.LEADER) return task.leader_key_wrap;
  return findMemberKeyWrap(task.id, user.id);
}
