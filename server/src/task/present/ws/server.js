// WebSocket server (gói M08): chạy chung cổng với HTTPS, đường dẫn /ws.
//
// Luồng bắt tay (mục 9.1), kiểm theo thứ tự, sai bước nào thì trả HTTP lỗi và KHÔNG nâng cấp:
//   1. Đúng đường dẫn /ws, nếu không thì 404.
//   2. Header Origin thuộc ALLOWED_ORIGINS, nếu không thì 403. Origin do TRÌNH DUYỆT tự gắn, trang
//      web không sửa được: đây là lớp chặn trang web lạ mở kết nối thay người dùng (A7).
//   3. Vé hợp lệ, chưa dùng, cùng IP (application/wsTicketService.js), nếu không thì 401.
//   (M09 chèn thêm: IP bị chặn, giới hạn số kết nối.)
// Từ chối ở bước bắt tay rẻ hơn nhiều so với mở kết nối rồi mới đóng.
// Qua hết thì nâng cấp, gắn ctx = { connId, userId, role, ip } cho kết nối. Từ đây mọi tin nhắn đều
// được xử lý với danh tính trong ctx, KHÔNG BAO GIỜ tin danh tính do client tự khai.
//
// Mỗi frame client gửi lên đi qua pipeline (pipeline.js) rồi mới tới handler theo type (handlers/).
//
// Nhịp tim ping/pong: heartbeat.js.
import { randomUUID } from 'node:crypto';
import { WebSocketServer } from 'ws';
import { WS_MAX_FRAME_BYTES } from '@taskledger/shared';
import { runPipeline } from './pipeline.js';
import { messageHandlers } from './handlers/index.js';
import { startHeartbeat } from './heartbeat.js';
import { openConnections, sendJson } from '../../infra/realtime/connections.js';
import { leaveAllRooms } from '../../infra/realtime/rooms.js';
import { wsTicketService } from '../../wiring.js';
import { config } from '../../../platform/config.js';
import { isTrustedProxyIp } from '../../../platform/trustedProxy.js';

/** Từ chối ở bước bắt tay: viết thẳng một response HTTP vào socket rồi đóng. */
function rejectUpgrade(socket, statusCode, statusText) {
  socket.end(`HTTP/1.1 ${statusCode} ${statusText}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

/**
 * Gắn WebSocket vào server HTTPS. options.heartbeat chỉ để test rút ngắn thời gian ping/pong.
 */
export function attachWebSocket(server, options = {}) {
  // noServer: thư viện ws không tự nghe cổng; ta tự quyết định nâng cấp hay từ chối trong sự kiện upgrade
  const webSocketServer = new WebSocketServer({
    noServer: true,
    // Frame lớn hơn 16 KB bị thư viện ws chặn NGAY khi đọc, chưa kịp nằm trong bộ nhớ, và đóng kết
    // nối với mã 1009 (mục 9.3). Mặc định của ws là 100 MB: một frame là đủ làm đầy bộ nhớ server.
    maxPayload: WS_MAX_FRAME_BYTES,
    // Tắt nén: frame nén nhỏ có thể bung ra rất lớn khi giải nén (tấn công "bom nén").
    perMessageDeflate: false,
  });

  /** IP của trình duyệt mở WebSocket (xem chú thích chỗ gọi). */
  function clientIpOfUpgrade(request) {
    const socketIp = request.socket.remoteAddress;
    const forwardedFor = request.headers['x-forwarded-for'];
    // Cùng luật với req.ip của service (platform/trustedProxy.js), để IP lúc xin vé và lúc mở WS khớp.
    if (config.mode === 'services' && isTrustedProxyIp(socketIp) && typeof forwardedFor === 'string') {
      return forwardedFor.split(',').at(-1).trim(); // gateway ghi đè header nên chỉ có một giá trị
    }
    return socketIp;
  }

  server.on('upgrade', async (request, socket, head) => {
    try {
      const requestUrl = new URL(request.url, 'http://localhost'); // chỉ để tách path và query
      if (requestUrl.pathname !== '/ws') return rejectUpgrade(socket, 404, 'Not Found');

      // Thiếu Origin cũng bị chặn: trình duyệt luôn gửi header này khi mở WebSocket
      if (!config.allowedOrigins.includes(request.headers.origin)) {
        return rejectUpgrade(socket, 403, 'Forbidden');
      }

      // IP phải khớp IP lúc xin vé (req.ip). Chạy chung một tiến trình: lấy từ kết nối TCP (app.js đặt
      // trust proxy = false). Chạy tách (GĐ2): kết nối đến từ gateway nên lấy IP gateway ghi vào
      // X-Forwarded-For, đúng như req.ip của service (platform/trustedProxy.js).
      const clientIp = clientIpOfUpgrade(request);
      const ticketOwner = await wsTicketService.consumeTicket(
        requestUrl.searchParams.get('ticket'),
        clientIp,
      );
      if (!ticketOwner) return rejectUpgrade(socket, 401, 'Unauthorized');

      webSocketServer.handleUpgrade(request, socket, head, webSocket => {
        const ctx = {
          connId: randomUUID(), // mã kết nối: một người mở 2 tab là 2 kết nối khác nhau
          userId: ticketOwner.userId,
          role: ticketOwner.role,
          ip: clientIp,
          displayName: ticketOwner.displayName, // tên người gửi, gắn vào chat.message (GĐ4)
        };
        handleConnection(webSocket, ctx);
        startHeartbeat(webSocket, options.heartbeat);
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
  webSocket.ctx = ctx; // gắn danh tính vào kết nối, để GĐ sau tìm kết nối theo userId hay phòng
  openConnections.add(webSocket);
  // BẮT BUỘC có bộ xử lý 'error'. Thư viện ws phát 'error' khi client vi phạm giao thức, ví dụ frame
  // quá maxPayload 16 KB (ws tự đóng kết nối với mã 1009 sau đó). Trong Node, sự kiện 'error' KHÔNG
  // ai nghe sẽ thành uncaughtException và làm SẬP CẢ SERVER: chỉ một frame 17 KB là mọi người mất
  // kết nối. Chỉ ghi log mã lỗi, không ghi nội dung frame.
  webSocket.on('error', error => {
    console.warn('Kết nối WebSocket lỗi:', ctx.connId, error.code ?? error.message);
  });
  webSocket.on('close', () => {
    openConnections.delete(webSocket);
    leaveAllRooms(webSocket); // không để kết nối đã chết nằm lại trong phòng
  });

  webSocket.on('message', async (rawData, isBinary) => {
    try {
      const frame = { rawData, isBinary };
      const pipelineResult = await runPipeline(ctx, frame);
      if (!pipelineResult.ok) {
        sendJson(webSocket, { type: 'error', code: pipelineResult.code, message: pipelineResult.message });
        if (pipelineResult.closeCode) webSocket.close(pipelineResult.closeCode);
        return;
      }

      const handler = messageHandlers[frame.message.type];
      if (!handler) {
        // type hợp lệ theo schema nhưng chưa có handler (các GĐ sau sẽ thêm)
        return sendJson(webSocket, {
          type: 'error',
          code: 'UNSUPPORTED',
          message: 'Chưa hỗ trợ loại tin này.',
        });
      }
      await handler(ctx, frame.message, webSocket);
    } catch (error) {
      // Lỗi bất ngờ (database lỗi...) chỉ ảnh hưởng frame này, không làm sập server hay kết nối.
      // Client chỉ nhận mã chung, chi tiết nằm trong log server.
      console.error('Lỗi xử lý tin WebSocket:', error);
      sendJson(webSocket, { type: 'error', code: 'INTERNAL', message: 'Có lỗi xảy ra, vui lòng thử lại.' });
    }
  });
}
