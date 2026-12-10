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
