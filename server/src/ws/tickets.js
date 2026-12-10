// Vé vào WebSocket (gói M08-R01), BẢN THÔ GĐ1.
//
// Vì sao cần vé: trình duyệt KHÔNG gửi được header Authorization khi mở WebSocket. Nếu chỉ dựa vào
// cookie thì một trang web lạ cũng mở được kết nối thay người dùng (trình duyệt tự gửi kèm cookie).
// Nên làm 2 bước:
//   1. Trình duyệt gọi REST GET /api/v1/ws-ticket (có cookie đăng nhập, có kiểm phiên của M02).
//   2. Trình duyệt mở /ws?ticket=<vé>. Server đổi vé lấy danh tính người dùng.
//
// GĐ1 cố ý còn thiếu (GĐ2 sửa):
//   - vé để trong bộ nhớ (Map): khởi động lại server là mất, chạy 2 server thì không dùng chung được;
//   - lưu nguyên vé chứ chưa băm: ai đọc được bộ nhớ hay database là dùng được vé;
//   - chưa gắn IP: vé bị lộ (ví dụ lọt vào log của proxy) thì máy khác dùng được.
import { randomBytes } from 'node:crypto';

export const TICKET_LIFETIME_MS = 30 * 1000; // 30 giây: đủ để trình duyệt mở kết nối ngay sau khi xin vé

/** vé -> { userId, role, expiresAt } */
const ticketsInMemory = new Map();

/** Cấp vé mới cho người đã đăng nhập. 32 byte ngẫu nhiên: không đoán được, không cần chữ ký. */
export function issueTicket(user) {
  const ticket = randomBytes(32).toString('base64url'); // base64url: đặt thẳng vào URL không cần mã hóa thêm
  ticketsInMemory.set(ticket, {
    userId: user.id,
    role: user.role,
    expiresAt: Date.now() + TICKET_LIFETIME_MS,
  });
  return ticket;
}

/**
 * Đổi vé lấy danh tính. Vé dùng MỘT LẦN: xóa ngay khi đọc, nên vé bị nghe lén sau khi đã dùng thì
 * vô dụng. Vé sai, hết hạn hay đã dùng đều trả null (không phân biệt, để kẻ dò vé không biết thêm gì).
 */
export function consumeTicket(ticket) {
  const ticketOwner = ticketsInMemory.get(ticket);
  ticketsInMemory.delete(ticket);
  if (!ticketOwner || ticketOwner.expiresAt < Date.now()) return null;
  return { userId: ticketOwner.userId, role: ticketOwner.role };
}
