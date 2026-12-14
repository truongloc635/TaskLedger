// Các bước "mở cửa" dùng chung cho mọi use case làm việc trên MỘT nhiệm vụ cụ thể (/tasks/:id/...).
//
// Vì sao gom một chỗ: xem nhiệm vụ, xem bài nộp, nhật ký và mọi hành động đều phải đi qua đúng các
// bước kiểm này. Viết một lần thì không use case nào "quên" một bước, và cách báo lỗi (không tìm
// thấy, không có quyền, sai trạng thái) nhất quán ở mọi nơi. Luật nằm ở domain/taskRules.js, file này
// chỉ đọc dữ liệu rồi đưa cho luật.
import { ROLE, isUuidV4 } from '@taskledger/shared';
import { assertCanView, assertCanAct, taskNotFound } from '../domain/taskRules.js';

/** @param {{ tasks: import('./port/ports.js').TaskRepository }} deps */
export function makeTaskAccess({ tasks }) {
  /**
   * Lấy nhiệm vụ mà người gọi ĐƯỢC XEM; không được xem hoặc không tồn tại thì "không tìm thấy".
   * Mọi use case trên một nhiệm vụ cụ thể đều bắt đầu bằng hàm này.
   */
  async function loadVisibleTask(user, taskId) {
    // id sai định dạng thì chắc chắn không có nhiệm vụ: báo luôn, khỏi hỏi database.
    if (!isUuidV4(taskId)) throw taskNotFound();
    const task = await tasks.findTaskForPolicy(taskId);
    assertCanView(user, task);
    return task;
  }

  /** Lấy nhiệm vụ để làm một hành động: kiểm xem được, đúng vai, đúng trạng thái (taskRules.assertCanAct). */
  async function loadTaskForAction(user, taskId, action) {
    if (!isUuidV4(taskId)) throw taskNotFound();
    const task = await tasks.findTaskForPolicy(taskId);
    assertCanAct(user, task, action);
    return task;
  }

  /** Khóa nhiệm vụ đã bọc cho chính người gọi: Lãnh đạo lấy ở bảng tasks, Nhân viên ở task_members. */
  async function findCallerKeyWrap(user, task) {
    if (user.role === ROLE.LEADER) return task.leader_key_wrap;
    return tasks.findMemberKeyWrap(task.id, user.id);
  }

  return { loadVisibleTask, loadTaskForAction, findCallerKeyWrap };
}
