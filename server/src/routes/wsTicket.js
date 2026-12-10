// GET /api/v1/ws-ticket: xin vé để mở WebSocket (gói M08-R01, mục 9.1).
// requireAuth của M02 kiểm phiên còn sống và tài khoản đã thiết lập xong, nên chỉ người dùng hợp lệ
// mới có vé. Đây là bước DUY NHẤT dùng cookie; kết nối WebSocket sau đó chỉ tin vào vé.
import { Router } from 'express';
import { requireAuth } from '../auth/index.js';
import { issueTicket, TICKET_LIFETIME_MS } from '../ws/tickets.js';

export const wsTicketRouter = Router();

wsTicketRouter.get('/', requireAuth, (req, res) => {
  const ticket = issueTicket(req.user);
  // no-store: vé không được nằm lại trong bộ nhớ đệm của trình duyệt hay proxy
  res.set('Cache-Control', 'no-store');
  res.json({ ticket, expiresInSeconds: TICKET_LIFETIME_MS / 1000 });
});
