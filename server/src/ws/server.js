// WebSocket server (gói M08), BẢN THÔ GĐ1: chạy chung cổng với HTTPS, đường dẫn /ws.
//
// Luồng một kết nối:
//   1. Trình duyệt gửi yêu cầu HTTP "Upgrade: websocket" tới /ws?ticket=<vé>.
//   2. Server đổi vé lấy danh tính (tickets.js). Vé sai thì trả HTTP 401 và KHÔNG nâng cấp:
//      từ chối ngay ở bước bắt tay rẻ hơn nhiều so với mở kết nối rồi mới đóng.
//   3. Vé đúng thì nâng cấp, gắn ctx = { connId, userId, role, ip } cho kết nối. Từ đây mọi tin
//      nhắn đều được xử lý với danh tính trong ctx, KHÔNG BAO GIỜ tin danh tính do client tự khai.
//
// GĐ1 cố ý còn thiếu (các GĐ sau sửa):
//   - chưa có phòng: tin gửi tới MỌI kết nối, kể cả người không thuộc nhiệm vụ (GĐ4);
//   - chưa kiểm schema, chưa giới hạn kích thước frame (GĐ3);
//   - chưa lưu tin vào database (GĐ4), chưa có ping/pong (GĐ6);
//   - chưa kiểm Origin và IP của vé (GĐ2).
import { randomUUID } from 'node:crypto';
import { WebSocketServer } from 'ws';
import { consumeTicket } from './tickets.js';

/** Mọi kết nối đang mở. GĐ1 phát tin cho tất cả (GĐ4 thay bằng phòng theo nhiệm vụ). */
const openConnections = new Set();

/** Từ chối ở bước bắt tay: viết thẳng một response HTTP vào socket rồi đóng. */
function rejectUpgrade(socket, statusCode, statusText) {
  socket.end(`HTTP/1.1 ${statusCode} ${statusText}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

export function attachWebSocket(server) {
  // noServer: thư viện ws không tự nghe cổng; ta tự quyết định nâng cấp hay từ chối trong sự kiện upgrade
  const webSocketServer = new WebSocketServer({ noServer: true });

  server.on('upgrade', (request, socket, head) => {
    const requestUrl = new URL(request.url, 'http://localhost'); // chỉ để tách path và query
    if (requestUrl.pathname !== '/ws') return rejectUpgrade(socket, 404, 'Not Found');

    const ticketOwner = consumeTicket(requestUrl.searchParams.get('ticket'));
    if (!ticketOwner) return rejectUpgrade(socket, 401, 'Unauthorized');

    webSocketServer.handleUpgrade(request, socket, head, webSocket => {
      const ctx = {
        connId: randomUUID(), // mã kết nối: một người mở 2 tab là 2 kết nối khác nhau
        userId: ticketOwner.userId,
        role: ticketOwner.role,
        ip: request.socket.remoteAddress,
      };
      handleConnection(webSocket, ctx);
    });
  });

  return webSocketServer;
}

function handleConnection(webSocket, ctx) {
  openConnections.add(webSocket);
  webSocket.on('close', () => openConnections.delete(webSocket));

  webSocket.on('message', rawData => {
    let frame;
    try {
      frame = JSON.parse(rawData.toString());
    } catch {
      return webSocket.send(
        JSON.stringify({ type: 'error', code: 'BAD_JSON', message: 'Tin nhắn không phải JSON.' }),
      );
    }

    if (frame.type === 'chat.send') {
      // senderId lấy từ ctx (danh tính của vé), không lấy từ frame: client có gửi senderId của
      // người khác thì cũng bị bỏ qua.
      const chatMessage = {
        type: 'chat.message',
        id: frame.id,
        taskId: frame.taskId,
        senderId: ctx.userId,
        ts: frame.ts,
        nonce: frame.nonce,
        ct: frame.payload?.ct,
        iv: frame.payload?.iv,
        kind: 'USER',
      };
      for (const connection of openConnections) connection.send(JSON.stringify(chatMessage));
    }
  });
}
