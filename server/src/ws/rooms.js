// Phòng chat theo nhiệm vụ (gói M08-R05). Mỗi nhiệm vụ là một phòng; chỉ kết nối ĐÃ JOIN phòng mới
// nhận tin của phòng đó.
//
// Vì sao cần phòng (lỗi của GĐ1 đến GĐ3): không có phòng thì tin của nhiệm vụ A tới cả người của
// nhiệm vụ B. Dù tin là bản mã, người ngoài vẫn biết nhiệm vụ đó đang trao đổi, ai nói, nói lúc nào,
// nói nhiều hay ít (siêu dữ liệu). Phòng bảo đảm ngay cả bản mã cũng chỉ tới đúng người.
//
// Phòng chỉ nằm trong bộ nhớ của server: kết nối mất thì phòng của kết nối đó mất theo, khởi động
// lại server thì client join lại. Không cần lưu database.
import { sendJson } from './connections.js';

/** taskId -> Set các WebSocket đang ở trong phòng */
const roomMembersByTaskId = new Map();

/**
 * Các phòng một kết nối đang ở, lưu ngay trên WebSocket. Có danh sách này thì khi kết nối đóng,
 * rời mọi phòng mà không phải duyệt qua tất cả các phòng của server.
 */
const joinedTaskIdsOf = webSocket => (webSocket.joinedTaskIds ??= new Set());

export function joinRoom(taskId, webSocket) {
  if (!roomMembersByTaskId.has(taskId)) roomMembersByTaskId.set(taskId, new Set());
  roomMembersByTaskId.get(taskId).add(webSocket);
  joinedTaskIdsOf(webSocket).add(taskId);
}

export function leaveRoom(taskId, webSocket) {
  const roomMembers = roomMembersByTaskId.get(taskId);
  roomMembers?.delete(webSocket);
  // Phòng trống thì xóa luôn, để Map không phình mãi theo số nhiệm vụ từng có người chat
  if (roomMembers?.size === 0) roomMembersByTaskId.delete(taskId);
  joinedTaskIdsOf(webSocket).delete(taskId);
}

/** Gọi khi kết nối đóng. */
export function leaveAllRooms(webSocket) {
  for (const taskId of [...joinedTaskIdsOf(webSocket)]) leaveRoom(taskId, webSocket);
}

export const isInRoom = (taskId, webSocket) => joinedTaskIdsOf(webSocket).has(taskId);

/**
 * Gửi một tin tới mọi kết nối trong phòng. Gói khác gọi hàm này dưới tên broadcastToTask
 * (M08-R08), ví dụ M05 phát task.updated khi trạng thái nhiệm vụ đổi.
 */
export function broadcastToRoom(taskId, message) {
  for (const webSocket of roomMembersByTaskId.get(taskId) ?? []) sendJson(webSocket, message);
}

// ---------- Khóa phòng khi chuẩn bị đóng nhiệm vụ (M08-R09, mục 9.5) ----------
//
// Lãnh đạo bấm Hoàn thành hoặc Hủy: server tính chatDigest rồi Lãnh đạo ký giao dịch. Giữa hai việc
// đó mà còn ai gửi tin thì chat trong database khác với dấu vân tay sắp ghi lên chain, và M05 sẽ từ
// chối đóng nhiệm vụ (CHAT_DIGEST_MISMATCH). Nên phải KHÓA phòng trước khi tính.
//
// Tự mở lại sau 2 phút: Lãnh đạo có thể bấm Từ chối trong hộp thoại ký, hoặc giao dịch thất bại. Không mở lại
// thì phòng bị khóa mãi, nhóm không chat được nữa.

export const ROOM_LOCK_DURATION_MS = 2 * 60 * 1000;

/** taskId -> bộ hẹn giờ tự mở khóa */
const unlockTimerByTaskId = new Map();

/** Khóa phòng, không nhận tin mới. Khóa lại khi đang khóa thì tính lại 2 phút từ lúc này. */
export function lockRoom(taskId) {
  clearTimeout(unlockTimerByTaskId.get(taskId));
  const unlockTimer = setTimeout(() => unlockRoom(taskId), ROOM_LOCK_DURATION_MS);
  unlockTimer.unref(); // bộ hẹn giờ không giữ tiến trình Node sống khi tắt server
  unlockTimerByTaskId.set(taskId, unlockTimer);
}

export function unlockRoom(taskId) {
  clearTimeout(unlockTimerByTaskId.get(taskId));
  unlockTimerByTaskId.delete(taskId);
}

export const isRoomLocked = taskId => unlockTimerByTaskId.has(taskId);

/**
 * Đóng hẳn phòng sau khi chat đã bị xóa: báo chat.purged để giao diện xóa bộ nhớ đệm và đóng khung
 * chat, rồi cho mọi kết nối rời phòng. Nhiệm vụ đã kết thúc nên không ai join lại được.
 */
export function closeRoom(taskId) {
  broadcastToRoom(taskId, { type: 'chat.purged', taskId });
  for (const webSocket of [...(roomMembersByTaskId.get(taskId) ?? [])]) leaveRoom(taskId, webSocket);
  unlockRoom(taskId);
}
