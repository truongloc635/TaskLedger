// GET /api/v1/ws-ticket: xin vé để mở WebSocket (gói M08-R01, mục 9.1).
// requireAuth của M02 kiểm phiên còn sống và tài khoản đã thiết lập xong, nên chỉ người dùng hợp lệ
// mới có vé. Đây là bước DUY NHẤT dùng cookie; kết nối WebSocket sau đó chỉ tin vào vé.
import { Router } from 'express';
import { requireAuth } from '../../infra/identity.js';
import { asyncHandler } from '../../../platform/http.js';
import { TICKET_LIFETIME_SECONDS } from '../../application/wsTicketService.js';
import { wsTicketService } from '../../wiring.js';

export const wsTicketRouter = Router();

wsTicketRouter.get(
  '/',
  requireAuth,
  asyncHandler(async (req, res) => {
    // req.ip: chạy chung, app.js đặt trust proxy = false nên đây là IP của kết nối TCP, không đọc
    // X-Forwarded-For (header đó client tự ghi gì cũng được). Chạy tách (GĐ2), service chỉ tin header đó
    // khi request đến từ chính máy này, tức là từ gateway, và gateway ghi đè giá trị client gửi.
    const ticket = await wsTicketService.issueTicket(req.user, req.ip);
    // no-store: vé không được nằm lại trong bộ nhớ đệm của trình duyệt hay proxy
    res.set('Cache-Control', 'no-store');
    res.json({ ticket, expiresInSeconds: TICKET_LIFETIME_SECONDS });
  }),
);
