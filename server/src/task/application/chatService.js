// Use case chat theo nhiệm vụ (gói M08): ai được vào phòng, lưu tin, đọc lịch sử.
//
// Phần "phòng" (kết nối nào đang ở phòng nào, phòng có đang khóa không) là trạng thái trong bộ nhớ của
// kết nối WebSocket nên nằm ở infra/realtime; handler ở present/ws ghép hai phần lại. File này chỉ lo
// phần có luật và có database.
import { isClosed, WS_HISTORY_PAGE_SIZE } from '@taskledger/shared';
import { canViewTask } from '../domain/policy.js';

/**
 * @param {object} deps
 * @param {import('./port/ports.js').TaskRepository} deps.tasks
 * @param {object} deps.messages  MessageRepository
 * @param {import('./port/ports.js').UserDirectory} deps.directory
 */
export function makeChatService({ tasks, messages, directory }) {
  /**
   * room.join: chỉ người XEM ĐƯỢC nhiệm vụ mới vào được phòng.
   *
   * - Dùng lại canViewTask của M05 (domain/policy.js), không tự viết điều kiện riêng: REST và chat
   *   cùng một quy tắc, sửa một chỗ là cả hai đúng.
   * - Đọc lại người dùng từ phần identity MỖI LẦN join (không dùng role lưu lúc bắt tay): cấp mật,
   *   vai trò hay trạng thái tài khoản có thể vừa bị Quản trị viên đổi.
   * - Không tồn tại hay không có quyền đều trả CÙNG một lỗi (chống IDOR).
   * - Nhiệm vụ đã kết thúc thì không vào được: chat đã bị xóa (BR-06).
   *
   * @returns {Promise<{ ok: true, taskId: string, loadParticipants: () => Promise<{id: string, name: string}[]> } | { ok: false, code: string, message: string }>}
   */
  async function authorizeJoin(userId, taskId) {
    const [task, user] = await Promise.all([
      tasks.findTaskForPolicy(taskId),
      directory.findAccessProfile(userId),
    ]);
    const canJoin = task && user && user.status === 'ACTIVE' && canViewTask(user, task);
    if (!canJoin) return { ok: false, code: 'ROOM_NOT_FOUND', message: 'Không tìm thấy nhiệm vụ.' };
    if (isClosed(task.status)) {
      return { ok: false, code: 'TASK_CLOSED', message: 'Nhiệm vụ đã kết thúc, phòng chat đã đóng.' };
    }
    return { ok: true, taskId: task.id, loadParticipants: () => findParticipants(task) };
  }

  /**
   * Những người trong phòng: Lãnh đạo và các thành viên, kèm tên hiển thị (room.joined). Chỉ id và tên.
   * Danh sách id lấy từ nhiệm vụ; tên hỏi danh bạ (bảng users thuộc phần identity, không JOIN nữa).
   */
  async function findParticipants(task) {
    const participantIds = [task.leader_id, ...task.memberIds];
    const namesById = await directory.findDisplayNames(participantIds);
    // Người không còn tài khoản thì bỏ ra, như phép JOIN cũ
    return participantIds.filter(id => namesById.has(id)).map(id => ({ id, name: namesById.get(id) }));
  }

  /**
   * Lưu một tin đã mã hóa. senderId là người gửi THẬT (từ ctx của kết nối), không lấy từ frame.
   * @returns {Promise<boolean>} false nếu trùng id (client gửi lại cùng một tin)
   */
  async function saveMessage(storedMessage) {
    try {
      await messages.insertMessage(storedMessage);
      return true;
    } catch (error) {
      if (error.code === 'ER_DUP_ENTRY') return false;
      throw error;
    }
  }

  /**
   * Một trang lịch sử, CŨ TRƯỚC MỚI SAU. before là id tin làm con trỏ (bỏ trống: trang mới nhất).
   * @returns {Promise<{ ok: true, rows: object[], hasMore: boolean } | { ok: false, code: string, message: string }>}
   */
  async function historyPage(taskId, before) {
    let cursor = null;
    if (before) {
      cursor = await messages.findMessageCursor(taskId, before);
      if (!cursor) return { ok: false, code: 'INVALID_CURSOR', message: 'Không tìm thấy tin nhắn làm mốc.' };
    }
    const { rows, hasMore } = await messages.findMessagePage(taskId, {
      cursor,
      pageSize: WS_HISTORY_PAGE_SIZE,
    });
    // Tên người gửi: hỏi danh bạ một lần cho cả trang (không JOIN bảng users của phần identity)
    const namesById = await directory.findDisplayNames(rows.map(row => row.sender_id));
    const namedRows = rows
      .reverse()
      .map(row => ({ ...row, sender_name: namesById.get(row.sender_id) ?? null }));
    return { ok: true, rows: namedRows, hasMore };
  }

  return { authorizeJoin, saveMessage, historyPage };
}
