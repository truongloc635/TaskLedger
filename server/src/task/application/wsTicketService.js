// Vé vào WebSocket (gói M08-R01, R02, mục 9.1).
//
// Vì sao cần vé: trình duyệt KHÔNG gửi được header Authorization khi mở WebSocket. Nếu chỉ dựa vào
// cookie thì một trang web lạ cũng mở được kết nối thay người dùng (trình duyệt tự gửi kèm cookie,
// tấn công A7). Nên làm 2 bước:
//   1. Trình duyệt gọi REST GET /api/v1/ws-ticket (có cookie đăng nhập, có kiểm phiên của M02).
//   2. Trình duyệt mở /ws?ticket=<vé>. Server đổi vé lấy danh tính người dùng.
//
// GĐ2 sửa 3 chỗ thiếu của GĐ1:
//   - vé lưu trong database (bảng ws_tickets) thay vì Map: khởi động lại server hay chạy nhiều
//     server vẫn dùng chung được;
//   - chỉ lưu bản băm SHA-256 của vé;
//   - vé gắn với IP lúc xin: vé bị lộ (lọt vào log proxy, lịch sử trình duyệt) thì máy khác không dùng được.
import { randomBytes, createHash } from 'node:crypto';

export const TICKET_LIFETIME_SECONDS = 30; // đủ để trình duyệt mở kết nối ngay sau khi xin vé
const TICKET_BYTES = 32;
const TICKET_TEXT_LENGTH = 43; // 32 byte viết bằng base64url (không có dấu = ở cuối) luôn dài 43 ký tự

/** Băm vé để lưu và tra cứu. Vé là 32 byte ngẫu nhiên nên SHA-256 thường là đủ, không cần Argon2. */
export const hashTicket = ticket => createHash('sha256').update(ticket, 'utf8').digest('hex');

/**
 * @param {{ wsTickets: object, directory: import('./port/ports.js').UserDirectory }} deps
 */
export function makeWsTicketService({ wsTickets, directory }) {
  /** Cấp vé mới cho người đã đăng nhập, gắn với IP đang xin vé. Trả vé gốc (chỉ người xin vé biết). */
  async function issueTicket(user, ip) {
    const ticket = randomBytes(TICKET_BYTES).toString('base64url'); // base64url: đặt thẳng vào URL
    await wsTickets.insertWsTicket({
      ticketHash: hashTicket(ticket),
      userId: user.id,
      ip,
      lifetimeSeconds: TICKET_LIFETIME_SECONDS,
    });
    return ticket;
  }

  /**
   * Đổi vé lấy danh tính. Trả { userId, role, displayName } hoặc null.
   * Vé sai, hết hạn, đã dùng, khác IP hay tài khoản không còn ACTIVE đều trả null như nhau: kẻ dò vé
   * không biết mình sai ở bước nào.
   */
  async function consumeTicket(ticket, ip) {
    // Vé không đúng hình dạng thì loại luôn, khỏi tốn một câu truy vấn database
    if (typeof ticket !== 'string' || ticket.length !== TICKET_TEXT_LENGTH) return null;

    const ticketHash = hashTicket(ticket);
    // Giành vé TRƯỚC khi so IP: vé bị dùng từ IP lạ nghĩa là vé đã lộ, nên đốt luôn vé đó.
    // Người dùng thật chỉ cần xin vé mới, còn kẻ cầm vé lộ không có lần thử thứ hai.
    if (!(await wsTickets.claimWsTicket(ticketHash))) return null;

    const ticketOwner = await wsTickets.findWsTicketOwner(ticketHash);
    if (!ticketOwner || ticketOwner.ip !== ip) return null;
    // Vai trò, trạng thái, tên đọc từ danh bạ NGAY LÚC kết nối (không lưu sẵn trong vé)
    const profile = await directory.findAccessProfile(ticketOwner.user_id);
    if (!profile || profile.status !== 'ACTIVE') return null;
    return { userId: profile.id, role: profile.role, displayName: profile.display_name };
  }

  return { issueTicket, consumeTicket };
}
