// WebSocket server (gói M08): chạy chung cổng với HTTPS, đường dẫn /ws.
//
// Luồng bắt tay (mục 9.1), kiểm theo thứ tự, sai bước nào thì trả HTTP lỗi và KHÔNG nâng cấp:
//   1. Đúng đường dẫn /ws, nếu không thì 404.
//   2. Header Origin thuộc ALLOWED_ORIGINS, nếu không thì 403. Origin do TRÌNH DUYỆT tự gắn, trang
//      web không sửa được: đây là lớp chặn trang web lạ mở kết nối thay người dùng (A7).
//   3. Vé hợp lệ, chưa dùng, cùng IP (tickets.js), nếu không thì 401.
//   (M09 chèn thêm: IP bị chặn, giới hạn số kết nối.)
// Từ chối ở bước bắt tay rẻ hơn nhiều so với mở kết nối rồi mới đóng.
// Qua hết thì nâng cấp, gắn ctx = { connId, userId, role, ip } cho kết nối. Từ đây mọi tin nhắn đều
// được xử lý với danh tính trong ctx, KHÔNG BAO GIỜ tin danh tính do client tự khai.
//
// Còn thiếu (các GĐ sau sửa):
//   - chưa có phòng: tin gửi tới MỌI kết nối, kể cả người không thuộc nhiệm vụ (GĐ4);
//   - chưa kiểm schema, chưa giới hạn kích thước frame (GĐ3);
//   - chưa lưu tin vào database (GĐ4), chưa có ping/pong (GĐ6).
import { randomUUID } from 'node:crypto';
import { WebSocketServer } from 'ws';
import { consumeTicket } from './tickets.js';
import { config } from '../config.js';

/** Mọi kết nối đang mở. GĐ1 phát tin cho tất cả (GĐ4 thay bằng phòng theo nhiệm vụ). */
const openConnections = new Set();

/** Từ chối ở bước bắt tay: viết thẳng một response HTTP vào socket rồi đóng. */
function rejectUpgrade(socket, statusCode, statusText) {
  socket.end(`HTTP/1.1 ${statusCode} ${statusText}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

export function attachWebSocket(server) {
  // noServer: thư viện ws không tự nghe cổng; ta tự quyết định nâng cấp hay từ chối trong sự kiện upgrade
  const webSocketServer = new WebSocketServer({ noServer: true });

  server.on('upgrade', async (request, socket, head) => {
    try {
      const requestUrl = new URL(request.url, 'http://localhost'); // chỉ để tách path và query
      if (requestUrl.pathname !== '/ws') return rejectUpgrade(socket, 404, 'Not Found');

      // Thiếu Origin cũng bị chặn: trình duyệt luôn gửi header này khi mở WebSocket
      if (!config.allowedOrigins.includes(request.headers.origin)) {
        return rejectUpgrade(socket, 403, 'Forbidden');
      }

      // IP lấy từ kết nối TCP, giống req.ip lúc xin vé (app.js đặt trust proxy = false),
      // nên cùng một máy thì hai bên khớp nhau.
      const clientIp = request.socket.remoteAddress;
      const ticketOwner = await consumeTicket(requestUrl.searchParams.get('ticket'), clientIp);
      if (!ticketOwner) return rejectUpgrade(socket, 401, 'Unauthorized');

      webSocketServer.handleUpgrade(request, socket, head, webSocket => {
        const ctx = {
          connId: randomUUID(), // mã kết nối: một người mở 2 tab là 2 kết nối khác nhau
          userId: ticketOwner.userId,
          role: ticketOwner.role,
          ip: clientIp,
        };
        handleConnection(webSocket, ctx);
      });
    } catch (error) {
      // Database lỗi khi đổi vé: trả 503 chung chung, không lộ chi tiết nội bộ cho client.
      // Không có try/catch thì lỗi trong hàm async này thành "unhandled rejection" và socket treo mãi.
      console.error('Lỗi khi bắt tay WebSocket:', error);
      rejectUpgrade(socket, 503, 'Service Unavailable');
    }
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
