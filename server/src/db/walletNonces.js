// Bảng wallet_nonces: nonce dùng để liên kết ví (M04-R03, mục 10.1).
//
// Vì sao cần nonce: nếu thông điệp ký lúc nào cũng giống nhau ("Liên kết ví với tài khoản an.nv"),
// ai chép được một chữ ký cũ là gửi lại được mãi mãi (tấn công phát lại, replay). Nonce ngẫu nhiên,
// sống 5 phút và chỉ dùng một lần, nên mỗi chữ ký chỉ có tác dụng đúng một lần, trong 5 phút đó.
//
// So thời gian bằng UTC_TIMESTAMP giống mọi bảng khác (pool đặt timezone 'Z'), để MySQL đặt giờ +7
// cũng không làm nonce hết hạn sớm hay muộn 7 tiếng.
import { query } from './pool.js';

export const WALLET_NONCE_LIFETIME_SECONDS = 5 * 60;

/** Lưu nonce mới cho một người dùng, hết hạn sau 5 phút. */
export async function insertWalletNonce(userId, nonce) {
  await query(
    'INSERT INTO wallet_nonces (nonce, user_id, expires_at) VALUES (?, ?, UTC_TIMESTAMP(3) + INTERVAL ? SECOND)',
    [nonce, userId, WALLET_NONCE_LIFETIME_SECONDS],
  );
}

/**
 * Lấy VÀ đánh dấu đã dùng nonce mới nhất còn hạn của người dùng, trong MỘT lệnh UPDATE có điều kiện.
 *
 * Vì sao không SELECT rồi mới UPDATE: hai request gửi cùng lúc sẽ cùng SELECT thấy nonce "chưa dùng"
 * rồi cùng dùng nó. UPDATE có điều kiện "used_at IS NULL" thì MySQL khóa dòng, chỉ một request đổi
 * được, request kia thấy 0 dòng bị đổi. Cùng cách với vé WebSocket (M08).
 *
 * Chỉ nhận nonce MỚI NHẤT: người dùng bấm xin nonce hai lần thì nonce cũ tự hết tác dụng.
 * @returns {Promise<string|null>} nonce đã lấy, hoặc null nếu không còn nonce hợp lệ.
 */
export async function claimLatestWalletNonce(userId) {
  const latestRows = await query(
    'SELECT nonce, used_at, expires_at > UTC_TIMESTAMP(3) AS is_fresh FROM wallet_nonces WHERE user_id = ? ORDER BY expires_at DESC LIMIT 1',
    [userId],
  );
  const latestNonce = latestRows[0];
  if (!latestNonce || latestNonce.used_at || !latestNonce.is_fresh) return null;

  const updateResult = await query(
    'UPDATE wallet_nonces SET used_at = UTC_TIMESTAMP(3) WHERE nonce = ? AND user_id = ? AND used_at IS NULL AND expires_at > UTC_TIMESTAMP(3)',
    [latestNonce.nonce, userId],
  );
  return updateResult.affectedRows === 1 ? latestNonce.nonce : null;
}
