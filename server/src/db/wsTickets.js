// Truy vấn bảng ws_tickets: vé vào WebSocket (gói M08-R01, mục 7.5).
// Bảng chỉ lưu BẢN BĂM của vé (ticket_hash), không lưu vé gốc. Lý do giống refresh token ở M02: ai đọc
// được database (sao lưu bị lộ, lỗi SQL injection ở chỗ khác) cũng không có vé để dùng.
import { query } from './pool.js';

/**
 * Lưu vé mới. Hạn 30 giây tính bằng đồng hồ của DATABASE (CURRENT_TIMESTAMP), cùng đồng hồ với lúc
 * kiểm tra trong claimWsTicket, nên không bị lệch giờ giữa máy chạy Node và máy chạy MySQL.
 */
export function insertWsTicket({ ticketHash, userId, ip, lifetimeSeconds }) {
  return query(
    'INSERT INTO ws_tickets (ticket_hash, user_id, ip, expires_at) VALUES (?, ?, ?, CURRENT_TIMESTAMP(3) + INTERVAL ? SECOND)',
    [ticketHash, userId, ip, lifetimeSeconds],
  );
}

/**
 * "Giành" vé: đánh dấu đã dùng NẾU vé còn hạn và chưa ai dùng. Trả true khi CHÍNH lần gọi này giành
 * được (affectedRows = 1).
 * Vì sao không SELECT kiểm tra rồi mới UPDATE: giữa 2 câu đó, một kết nối khác cũng SELECT thấy vé
 * "chưa dùng", thế là một vé mở được 2 kết nối. UPDATE có điều kiện là thao tác nguyên tử: chỉ một
 * bên đổi được used_at từ NULL. Cùng cách với cờ overdue_notified của M05 và mã TOTP của M02.
 */
export async function claimWsTicket(ticketHash) {
  const result = await query(
    'UPDATE ws_tickets SET used_at = CURRENT_TIMESTAMP(3) WHERE ticket_hash = ? AND used_at IS NULL AND expires_at > CURRENT_TIMESTAMP(3)',
    [ticketHash],
  );
  return result.affectedRows === 1;
}

/**
 * Chủ vé và IP lúc xin vé. Đọc lại role và status từ bảng users ngay lúc kết nối (không lưu sẵn
 * trong vé): tài khoản vừa bị vô hiệu hóa hay đổi vai trò trong 30 giây đó vẫn bị chặn đúng.
 * display_name: tên người gửi gắn vào mỗi chat.message (GĐ4), đọc một lần lúc kết nối.
 */
export async function findWsTicketOwner(ticketHash) {
  const rows = await query(
    'SELECT ws_tickets.ip, users.id AS user_id, users.role, users.status, users.display_name FROM ws_tickets JOIN users ON users.id = ws_tickets.user_id WHERE ws_tickets.ticket_hash = ?',
    [ticketHash],
  );
  return rows[0] || null;
}
