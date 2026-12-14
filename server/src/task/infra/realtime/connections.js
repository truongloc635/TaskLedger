// Danh sách kết nối đang mở và hàm gửi tin (gói M08). Tách riêng để server.js và các handler cùng
// dùng mà không import vòng tròn lẫn nhau.

/** Mọi kết nối đang mở. Mỗi phần tử là WebSocket, có gắn thêm .ctx lúc bắt tay. */
export const openConnections = new Set();

/**
 * Gửi một tin (object) dạng JSON. Bỏ qua nếu kết nối đã đóng hoặc đang đóng: gọi send lúc đó
 * thư viện ws báo lỗi, mà một kết nối hỏng không được làm hỏng việc gửi cho người khác.
 */
export function sendJson(webSocket, message) {
  if (webSocket.readyState === webSocket.OPEN) webSocket.send(JSON.stringify(message));
}

/** Gửi tin lỗi theo đúng dạng mục 9.3: { type: 'error', code, message }. message tiếng Việt, chung chung. */
export const sendError = (webSocket, code, message) => sendJson(webSocket, { type: 'error', code, message });

// ---------- Hàm xuất cho gói khác (M08-R08): port Realtime (task/wiring.js) và identityHooks ----------

/** Các kết nối đang mở của một người. Một người có thể mở nhiều tab: mỗi tab một kết nối. */
const connectionsOfUser = userId => [...openConnections].filter(webSocket => webSocket.ctx.userId === userId);

/**
 * Gửi thông báo cho MỘT người trên mọi tab đang mở (M05 dùng khi giao việc, nộp bài, quá hạn...).
 * Người đó không online thì thôi: thông báo realtime chỉ để nhắc, dữ liệu thật vẫn nằm ở REST API.
 */
export function notifyUser(userId, notification) {
  for (const webSocket of connectionsOfUser(userId)) sendJson(webSocket, notification);
}

/**
 * Đóng MỌI kết nối của một người (M02 gọi khi Quản trị viên vô hiệu hóa tài khoản, M02-R13).
 * Vì sao phải đóng: quyền chỉ được kiểm lúc bắt tay và lúc join phòng. Không đóng thì tài khoản đã bị
 * vô hiệu hóa vẫn ngồi trong phòng chat nhận tin cho tới khi tự tắt trình duyệt.
 * Mã 4001 (phiên hết hạn, mục 9.3): giao diện thấy mã này thì đưa về trang đăng nhập, không tự nối lại.
 */
export function disconnectUser(userId) {
  for (const webSocket of connectionsOfUser(userId)) webSocket.close(4001, 'Phiên đã kết thúc');
}

/**
 * Gửi cho mọi kết nối của Quản trị viên (M09 dùng cho security.alert, security.stats).
 * Vai trò lấy từ ctx lúc bắt tay; đổi vai trò thì kết nối cũ bị đóng (xem admin.js), nên không có
 * chuyện người vừa bị bỏ quyền Quản trị viên vẫn nhận cảnh báo an ninh.
 */
export function broadcastToAdmins(message) {
  for (const webSocket of openConnections) {
    if (webSocket.ctx.role === 'ADMIN') sendJson(webSocket, message);
  }
}
