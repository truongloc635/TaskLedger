// WebSocket server (gói M08). Bản khung: từ chối mọi kết nối cho tới khi M08 làm xong.
// M08 thay bằng: kiểm tra vé, pipeline xử lý tin (M08-R03), phòng theo nhiệm vụ.
// M09 gắn 10 lớp phòng thủ vào pipeline; thư mục vulnerable/ chứa bộ xử lý cố ý lỗi cho chế độ demo.
export function attachWebSocket(server) {
  server.on('upgrade', (_req, socket) => {
    socket.end(
      'HTTP/1.1 501 Not Implemented\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nWebSocket chưa làm (gói M08)\r\n',
    );
  });
}
