// Luật nghiệp vụ của nhiệm vụ (task/domain), ngoài phần "ai được xem, làm gì" đã có ở policy.js.
// Hàm thuần: nhận dữ liệu đã đọc lên, trả kết quả hoặc ném appError. Không đọc ghi database.
//
// Trước GĐ1c các luật này nằm rải rác: trong route (tạo nhiệm vụ, kiểm thành viên), trong
// tasks/access.js (thứ tự 404 → 403 → 409), trong runTaskAction.js (ai nhận thông báo).
import { ROLE } from '@taskledger/shared';
import { appError, ERROR_KIND } from '../../platform/errors.js';
import { canViewTask, isActorFor, isAllowedInStatus } from './policy.js';

export const MIN_DEADLINE_AHEAD_SECONDS = 60 * 60; // hạn chót phải cách hiện tại ít nhất 1 giờ

/** Hash 32 byte 0: dùng cho hành động không kèm dữ liệu (nhận việc). */
export const ZERO_DATA_HASH = '0x' + '0'.repeat(64);

// ---------- Mở cửa một nhiệm vụ: 404 → 403 → 409 ----------

/**
 * Lỗi khi KHÔNG ĐƯỢC XEM nhiệm vụ, và cũng chính là lỗi khi nhiệm vụ KHÔNG TỒN TẠI.
 *
 * Vì sao báo "không tìm thấy" mà không báo "không có quyền" (M05-R02): nếu báo khác nhau, kẻ dò thử
 * từng id sẽ phân biệt được "id này có nhiệm vụ, chỉ là tôi không được xem" với "id này trống". Như
 * vậy là đã lộ thông tin: có một nhiệm vụ mật tồn tại. Trả CÙNG một lỗi thì từ bên ngoài không phân biệt được.
 */
export const taskNotFound = () => appError(ERROR_KIND.NOT_FOUND, 'NOT_FOUND', 'Không tìm thấy nhiệm vụ.');

export const invalidState = () =>
  appError(
    ERROR_KIND.CONFLICT,
    'INVALID_STATE',
    'Trạng thái hiện tại của nhiệm vụ không cho phép thao tác này.',
  );

/** Ném taskNotFound nếu không có nhiệm vụ hoặc người này không được xem. */
export function assertCanView(user, task) {
  if (!task || !canViewTask(user, task)) throw taskNotFound();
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
 * Được làm hành động này trên nhiệm vụ này không. Kiểm theo thứ tự:
 *   1. Có được XEM không?              không -> không tìm thấy (404)
 *   2. Có đúng VAI không?              không -> không có quyền (403)
 *   3. Trạng thái có cho phép không?   không -> xung đột (409)
 *
 * Vì sao bước 2 được báo "không có quyền": tới bước 2 thì người gọi ĐÃ được xem nhiệm vụ này (họ là
 * thành viên hoặc Lãnh đạo), tức là đã biết nó tồn tại. Báo rõ không lộ thêm gì, mà giúp họ hiểu vì
 * sao bị từ chối. Quy tắc "không tìm thấy" là để che nhiệm vụ với NGƯỜI NGOÀI.
 */
export function assertCanAct(user, task, action) {
  assertCanView(user, task);
  if (!isActorFor(user, task, action)) {
    throw appError(ERROR_KIND.FORBIDDEN, 'FORBIDDEN', WRONG_ACTOR_MESSAGE_BY_ACTION[action]);
  }
  if (!isAllowedInStatus(task, action)) throw invalidState();
}

// ---------- Tạo nhiệm vụ (T1, M05-R04) ----------

/** Điều kiện phụ thuộc người giao và thời điểm hiện tại. deadline, nowSeconds tính bằng giây. */
export function assertCanCreateTask({ classification, deadline }, leader, nowSeconds) {
  if (classification > leader.clearance) {
    // R-ACL-02: Lãnh đạo cấp Mật không được tạo việc Tuyệt mật, nếu không sẽ "tự nâng quyền" mình.
    throw appError(
      ERROR_KIND.INVALID,
      'CLASSIFICATION_TOO_HIGH',
      'Cấp mật nhiệm vụ không được cao hơn cấp mật của bạn.',
    );
  }
  if (deadline < nowSeconds + MIN_DEADLINE_AHEAD_SECONDS) {
    throw appError(ERROR_KIND.INVALID, 'DEADLINE_TOO_SOON', 'Hạn chót phải cách hiện tại ít nhất 1 giờ.');
  }
}

/**
 * Một người có được làm thành viên nhiệm vụ không (R-ACL-03: server kiểm lại, không tin trình duyệt).
 * Vai trò, cấp mật, khóa công khai lấy từ phần identity, vì đó là dữ liệu Quản trị viên quản lý.
 *   - là Nhân viên (STAFF) đang hoạt động (ACTIVE): không giao việc cho tài khoản bị khóa, vô hiệu;
 *   - đã tạo cặp khóa: Lãnh đạo bọc khóa nhiệm vụ bằng khóa công khai này, chưa có khóa thì người đó
 *     không bao giờ mở được nhiệm vụ;
 *   - có cấp mật >= cấp mật nhiệm vụ (R-ACL-01).
 *
 * @param candidate     { role, status, clearance, has_keys } hoặc null nếu không có người này
 * @param memberNumber  số thứ tự người dùng nhìn thấy (1, 2, 3...) để báo lỗi dễ hiểu
 */
export function assertEligibleMember(candidate, memberNumber, classification) {
  if (!candidate || candidate.role !== ROLE.STAFF || candidate.status !== 'ACTIVE') {
    throw appError(
      ERROR_KIND.INVALID,
      'INVALID_MEMBER',
      `Thành viên thứ ${memberNumber} không phải nhân viên đang hoạt động.`,
    );
  }
  if (!candidate.has_keys) {
    throw appError(
      ERROR_KIND.INVALID,
      'INVALID_MEMBER',
      `Thành viên thứ ${memberNumber} chưa tạo khóa mã hóa.`,
    );
  }
  if (candidate.clearance < classification) {
    throw appError(ERROR_KIND.INVALID, 'INVALID_MEMBER', `Thành viên thứ ${memberNumber} không đủ cấp mật.`);
  }
}

// ---------- Ai nhận thông báo sau mỗi hành động (mục 9.3) ----------

/**
 * Báo ai, loại thông báo gì sau mỗi hành động. Không báo người vừa tự làm.
 * "Ai được làm, từ trạng thái nào, sang trạng thái nào" nằm ở shared/taskStateMachine.js (dùng chung
 * với trình duyệt); ở đây chỉ còn phần riêng của server là thông báo.
 */
export const TASK_NOTIFICATIONS = Object.freeze({
  create: { kind: 'ASSIGNED', recipients: 'members' }, // T1
  accept: null, // T2: Lãnh đạo thấy qua task.updated
  feedback: { kind: 'FEEDBACK', recipients: 'leader' }, // T3
  submit: { kind: 'SUBMITTED', recipients: 'leader' }, // T4
  rework: { kind: 'REWORK', recipients: 'members' }, // T5
  complete: { kind: 'CLOSED', recipients: 'members' }, // T6
  cancel: { kind: 'CLOSED', recipients: 'members' }, // T7
});

/** Danh sách id người nhận thông báo của một hành động (rỗng nếu hành động không báo ai). */
export function notificationRecipients(task, action) {
  const rule = TASK_NOTIFICATIONS[action];
  if (!rule) return { kind: null, recipientIds: [] };
  return { kind: rule.kind, recipientIds: rule.recipients === 'leader' ? [task.leader_id] : task.memberIds };
}

/** Nhiệm vụ đã kết thúc (Hoàn thành/Hủy) thì quá hạn không còn ý nghĩa; báo cả Lãnh đạo và thành viên. */
export const overdueRecipients = task => [task.leader_id, ...task.memberIds];
