// Nhịp tim của kết nối WebSocket (gói M08-R07, mục 9.3).
//
// Vì sao cần: kết nối TCP có thể "chết lặng". Ví dụ laptop gập màn hình, mất wifi, router rớt mạng:
// không ai gửi gói đóng kết nối, nên server tưởng kết nối vẫn sống. Không phát hiện thì:
//   - kết nối chết nằm mãi trong phòng, server vẫn cố gửi tin vào đó, tốn bộ nhớ;
//   - kẻ tấn công mở hàng nghìn kết nối rồi bỏ mặc để làm cạn tài nguyên server.
// Cách làm: cứ 30 giây server gửi một khung ping (loại khung điều khiển có sẵn trong giao thức
// WebSocket, trình duyệt TỰ trả lời pong, code giao diện không phải làm gì). 10 giây không thấy pong
// thì coi như kết nối đã chết.

export const PING_INTERVAL_MS = 30 * 1000;
export const PONG_TIMEOUT_MS = 10 * 1000;

/**
 * Bật nhịp tim cho một kết nối. Tự dừng khi kết nối đóng.
 * Thời gian truyền vào được để test chạy nhanh (không phải chờ 30 giây thật).
 */
export function startHeartbeat(
  webSocket,
  { pingIntervalMs = PING_INTERVAL_MS, pongTimeoutMs = PONG_TIMEOUT_MS } = {},
) {
  let pongTimer = null;

  const pingTimer = setInterval(() => {
    if (pongTimer) return; // ping trước vẫn đang chờ pong: không gửi chồng thêm
    webSocket.ping();
    pongTimer = setTimeout(() => {
      // terminate() chứ không close(): close() gửi khung đóng rồi CHỜ bên kia trả lời, mà kết nối
      // đã chết thì không ai trả lời. terminate() hủy socket ngay lập tức.
      webSocket.terminate();
    }, pongTimeoutMs);
  }, pingIntervalMs);

  webSocket.on('pong', () => {
    clearTimeout(pongTimer);
    pongTimer = null;
  });

  webSocket.on('close', () => {
    clearInterval(pingTimer);
    clearTimeout(pongTimer);
  });
}
