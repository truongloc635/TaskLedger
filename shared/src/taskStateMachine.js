// MÁY TRẠNG THÁI của nhiệm vụ (bảng T2 đến T7), dùng chung cho server và trình duyệt (A GĐ4).
//
// Vì sao đặt ở shared/ thay vì để server một bản, client một bản:
//   Trước GĐ4, server có bảng quyền trong policy.js, còn TaskDetailPage tự viết lại bằng chuỗi if
//   ("isSubmitter && status === 'ASSIGNED' thì hiện nút Nhận"). Hai bản viết tay thì sớm muộn lệch
//   nhau: sửa luật ở server mà quên sửa giao diện thì nút hiện ra nhưng bấm luôn bị 409, hoặc nút cần
//   có lại không hiện. Một bảng duy nhất thì sửa một chỗ, hai bên cùng đúng.
//
// Ai giữ vai trò gì:
//   - SERVER dùng bảng này để KIỂM (là lớp bảo vệ thật, chạy hai lần: trước và sau khi khóa dòng).
//   - TRÌNH DUYỆT dùng bảng này chỉ để HIỆN hay ẨN nút cho gọn. Ẩn nút không phải bảo mật: kẻ gian gọi
//     thẳng API thì server vẫn chặn.
//
// File này là hàm THUẦN: không biết database, không biết HTTP, không biết React. Nhờ vậy test được ở
// mọi nơi và cả hai phía import được.
import { TASK_STATUS, isClosed } from './constants.js';

/**
 * Mỗi dòng ứng với đúng một dòng của bảng chuyển trạng thái trong tài liệu thiết kế:
 *   actor          ai được làm: 'submitter' (Người nộp), 'member' (thành viên bất kỳ), 'leader'
 *   fromStatuses   trạng thái hiện tại cho phép làm
 *   nextStatus     trạng thái sau khi làm; null = giữ nguyên (phản hồi T3 không đổi trạng thái, BR-04)
 *
 * T1 (giao nhiệm vụ) không có ở đây: lúc đó chưa có nhiệm vụ để xét trạng thái. Nhiệm vụ mới luôn bắt
 * đầu ở INITIAL_TASK_STATUS.
 */
export const TASK_ACTION_RULES = Object.freeze({
  accept: { actor: 'submitter', fromStatuses: [TASK_STATUS.ASSIGNED], nextStatus: TASK_STATUS.IN_PROGRESS }, // T2
  feedback: {
    actor: 'member',
    fromStatuses: [TASK_STATUS.ASSIGNED, TASK_STATUS.IN_PROGRESS],
    nextStatus: null,
  }, // T3
  submit: { actor: 'submitter', fromStatuses: [TASK_STATUS.IN_PROGRESS], nextStatus: TASK_STATUS.SUBMITTED }, // T4
  rework: { actor: 'leader', fromStatuses: [TASK_STATUS.SUBMITTED], nextStatus: TASK_STATUS.IN_PROGRESS }, // T5
  complete: { actor: 'leader', fromStatuses: [TASK_STATUS.SUBMITTED], nextStatus: TASK_STATUS.COMPLETED }, // T6
  cancel: {
    actor: 'leader',
    fromStatuses: [TASK_STATUS.ASSIGNED, TASK_STATUS.IN_PROGRESS, TASK_STATUS.SUBMITTED],
    nextStatus: TASK_STATUS.CANCELLED,
  }, // T7
});

/** Trạng thái của nhiệm vụ vừa giao (T1). */
export const INITIAL_TASK_STATUS = TASK_STATUS.ASSIGNED;

/** Trạng thái hiện tại có cho phép hành động này không. Hành động lạ thì luôn false. */
export function isActionAllowedInStatus(status, action) {
  return TASK_ACTION_RULES[action]?.fromStatuses.includes(status) ?? false;
}

/**
 * Trạng thái sau khi làm hành động. Gọi khi chưa kiểm isActionAllowedInStatus là lỗi lập trình, nên
 * ném lỗi thay vì trả bừa một giá trị.
 */
export function nextStatusAfter(status, action) {
  if (!isActionAllowedInStatus(status, action)) {
    throw new Error(`Không thể "${action}" khi nhiệm vụ đang ở ${status}`);
  }
  return TASK_ACTION_RULES[action].nextStatus ?? status;
}

/**
 * Vai của một người trong một nhiệm vụ. Truyền id (không truyền cả đối tượng user) để server và trình
 * duyệt cùng gọi được dù hai bên đặt tên cột khác nhau (leader_id ở server, leaderId ở trình duyệt).
 * @returns {{ isLeader: boolean, isMember: boolean, isSubmitter: boolean }}
 */
export function roleInTask({ userId, leaderId, submitterId, memberIds }) {
  const isMember = memberIds.includes(userId);
  return {
    isLeader: userId === leaderId,
    isMember,
    // Người nộp luôn là một thành viên (POST /tasks đã kiểm); kiểm cả isMember để chắc chắn.
    isSubmitter: isMember && userId === submitterId,
  };
}

/** Người có vai này có phải là "actor" của hành động không (chưa xét trạng thái). */
export function isActorOf(role, action) {
  const actor = TASK_ACTION_RULES[action]?.actor;
  if (actor === 'leader') return role.isLeader;
  if (actor === 'submitter') return role.isSubmitter;
  if (actor === 'member') return role.isMember;
  return false;
}

/**
 * Các hành động người này làm được NGAY BÂY GIỜ, theo đúng thứ tự trong bảng. Trình duyệt dùng để
 * quyết định hiện nút nào. Nhiệm vụ đã kết thúc thì không còn hành động nào.
 * @param {string} status trạng thái hiện tại
 * @param {{ isLeader: boolean, isMember: boolean, isSubmitter: boolean }} role kết quả roleInTask
 * @returns {string[]}
 */
export function availableActions(status, role) {
  if (isClosed(status)) return [];
  return Object.keys(TASK_ACTION_RULES).filter(
    action => isActorOf(role, action) && isActionAllowedInStatus(status, action),
  );
}
