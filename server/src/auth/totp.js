// 2FA TOTP (mục 10.1, M02-R04): mã 6 số, chu kỳ 30 giây, lệch tối đa ±1 chu kỳ,
// mỗi mã chỉ dùng được một lần, bí mật lưu dạng mã hóa AES-256-GCM bằng TOTP_ENC_KEY.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { authenticator } from 'otplib';
import QRCode from 'qrcode';
import { config } from '../platform/config.js';
import { query } from '../platform/pool.js';

const STEP_SEC = 30;
const totp = authenticator.clone({ window: 1, step: STEP_SEC });
const ISSUER = 'TaskLedger';

/** Bí mật mới: 20 byte (160 bit) theo khuyến nghị RFC 4226, mã hóa base32 cho ứng dụng xác thực. */
export const newSecret = () => totp.generateSecret(20);

// ---------- Mã hóa bí mật khi lưu DB ----------
// Định dạng cột totp_secret_enc: "v1.<iv>.<tag>.<bản mã>" (base64). AAD là id người dùng: bản mã
// của người này chép sang dòng của người khác sẽ không giải mã được.

export function encryptSecret(secret, userId) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', config.totpEncKey, iv);
  cipher.setAAD(Buffer.from(userId, 'utf8'));
  const ct = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return ['v1', iv, cipher.getAuthTag(), ct]
    .map(p => (typeof p === 'string' ? p : p.toString('base64')))
    .join('.');
}

export function decryptSecret(stored, userId) {
  const [version, iv, tag, ct] = String(stored).split('.');
  if (version !== 'v1' || !iv || !tag || !ct) throw new Error('Bí mật TOTP sai định dạng');
  const decipher = createDecipheriv('aes-256-gcm', config.totpEncKey, Buffer.from(iv, 'base64'));
  decipher.setAAD(Buffer.from(userId, 'utf8'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(ct, 'base64')), decipher.final()]).toString('utf8');
}

// ---------- Thiết lập ----------

/** Đường dẫn otpauth và ảnh QR (data URL) để quét bằng Google Authenticator. */
export async function provisioning(username, secret) {
  const otpauthUrl = totp.keyuri(username, ISSUER, secret);
  return { otpauthUrl, qrDataUrl: await QRCode.toDataURL(otpauthUrl) };
}

// ---------- Kiểm tra mã ----------

/**
 * Kiểm tra mã và "tiêu thụ" chu kỳ của nó. Trả true nếu mã đúng và chưa từng dùng.
 *
 * Chống dùng lại: mã đúng ứng với chu kỳ step = floor(now / 30) + delta (delta ∈ {-1, 0, 1}).
 * Chỉ chấp nhận khi step lớn hơn chu kỳ đã dùng gần nhất (cột totp_last_step). Việc so sánh và
 * ghi nằm trong một câu UPDATE có điều kiện, nên hai request dùng cùng một mã gửi đồng thời thì
 * chỉ một request thắng.
 */
export async function verifyAndConsume(user, code, now = Date.now()) {
  if (!user.totp_secret_enc || !/^\d{6}$/.test(code)) return false;
  let secret;
  try {
    secret = decryptSecret(user.totp_secret_enc, user.id);
  } catch {
    return false;
  }
  // Kiểm mã và tính chu kỳ theo CÙNG mốc now. Để otplib tự lấy giờ hệ thống thì hai mốc có thể rơi
  // vào hai chu kỳ khác nhau ở ranh giới 30 giây, chu kỳ ghi lệch 1 và một mã dùng được 2 lần.
  const delta = totp.clone({ epoch: now }).checkDelta(code, secret);
  if (delta === null) return false;

  const step = Math.floor(now / 1000 / STEP_SEC) + delta;
  const result = await query(
    'UPDATE users SET totp_last_step = ? WHERE id = ? AND (totp_last_step IS NULL OR totp_last_step < ?)',
    [step, user.id, step],
  );
  return result.affectedRows === 1;
}
