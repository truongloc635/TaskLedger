// Khóa người dùng ECDH P-256, bọc bằng mật khẩu khóa (M06-R01, R02, R03, mục 9.4).
//
// Luồng (SC03): lần đầu đăng nhập, trình duyệt sinh cặp khóa. Khóa CÔNG KHAI gửi lên server để người
// khác bọc khóa nhiệm vụ cho mình. Khóa BÍ MẬT cũng gửi lên server, nhưng đã bị khóa bằng "mật khẩu
// khóa" (khác mật khẩu đăng nhập). Server giữ hộ mà không mở được; người dùng đổi máy vẫn tải về được.
//
// Vì sao PBKDF2 310000 vòng: server bị lộ thì kẻ tấn công có encPrivateKey và đoán mật khẩu khóa
// offline. Mỗi lần đoán phải chạy 310000 vòng SHA-256 (mức OWASP khuyến nghị), đoán chậm đi chừng ấy lần.
// Salt 16 byte ngẫu nhiên: hai người cùng mật khẩu vẫn ra hai khóa khác nhau, không dùng được bảng tính sẵn.
//
// M07 GĐ11: thêm KHÓA VÍ blockchain (secp256k1, 32 byte) bọc chung trong cùng bản mã, thay cho MetaMask.
// Mỗi người vẫn có ví riêng, khóa ví chỉ mở được bằng mật khẩu khóa của chính họ, nên chữ ký trên chain
// vẫn chứng minh "chính người này đã làm" (chống chối bỏ). Bản rõ trước khi mã hóa có dạng:
//   "TLW1" (4 byte đánh dấu) || khóa ví (32 byte) || khóa ECDH dạng PKCS8
// Vì sao gộp chung một bản mã: server không phải đổi bảng hay API, và một passphrase mở được cả hai.
// Hai khóa vẫn ĐỘC LẬP (không suy ra nhau): khóa ECDH để mã hóa, khóa ví để ký giao dịch.
// Bản mã kiểu cũ (chỉ có PKCS8) vẫn mở được: không có dấu "TLW1" thì hiểu là tài khoản chưa có ví.
import { bytesToBase64, base64ToBytes, textToBytes, randomBytes } from './encoding.js';
import { IV_BYTES } from './symmetric.js';

const subtle = globalThis.crypto.subtle;

export const PBKDF2_ITERATIONS = 310_000;
const SALT_BYTES = 16;
const ECDH_P256 = { name: 'ECDH', namedCurve: 'P-256' };

// Dấu đánh dấu bản rõ có kèm khóa ví (chữ "TLW1" = TaskLedger Wallet phiên bản 1).
const WALLET_MARKER = new Uint8Array([0x54, 0x4c, 0x57, 0x31]);
export const WALLET_KEY_BYTES = 32;
// Bậc n của đường cong secp256k1: khóa bí mật hợp lệ phải nằm trong khoảng 1..n-1.
const SECP256K1_ORDER = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

const bytesToBigInt = bytes => bytes.reduce((accumulated, byte) => (accumulated << 8n) | BigInt(byte), 0n);

/**
 * Sinh khóa ví secp256k1 bằng bộ sinh số ngẫu nhiên an toàn của trình duyệt.
 * Vòng lặp chỉ để loại trường hợp rơi ngoài 1..n-1, xác suất khoảng 1/2^128: thực tế chạy đúng 1 lần.
 */
export function generateWalletKey() {
  for (;;) {
    const candidate = randomBytes(WALLET_KEY_BYTES);
    const value = bytesToBigInt(candidate);
    if (value > 0n && value < SECP256K1_ORDER) return candidate;
  }
}

const hasWalletMarker = bytes =>
  bytes.length > WALLET_MARKER.length + WALLET_KEY_BYTES &&
  WALLET_MARKER.every((markerByte, index) => bytes[index] === markerByte);

/** Sai mật khẩu khóa. Giao diện (M07) bắt lỗi này để báo "Mật khẩu khóa không đúng". */
export class WrongPassphraseError extends Error {
  constructor() {
    super('Mật khẩu khóa không đúng.');
    this.name = 'WrongPassphrase';
  }
}

/** Khóa AES-256-GCM lấy từ mật khẩu khóa. Không xuất được: chỉ dùng để bọc và mở khóa bí mật. */
async function deriveWrappingKey(passphrase, salt, iterations) {
  const passphraseKey = await subtle.importKey('raw', textToBytes(passphrase), 'PBKDF2', false, [
    'deriveKey',
  ]);
  return subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    passphraseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/**
 * Chỉ giữ 4 trường cần thiết của JWK công khai. Web Crypto còn thêm ext, key_ops: bỏ đi để bản gửi
 * server gọn, và để cùng một khóa luôn ra đúng một chuỗi JSON.
 */
const toPublicJwk = ({ kty, crv, x, y }) => ({ kty, crv, x, y });

/**
 * Sinh cặp khóa mới và bọc khóa bí mật bằng mật khẩu khóa (M06-R01).
 * @param {string} passphrase
 * GĐ11: kèm khóa ví mới. walletPrivateKey (32 byte) trả về để giao diện tính địa chỉ ví và ký liên kết
 * ví ngay sau thiết lập; byte này chỉ sống trong bộ nhớ của tab, không gửi lên server ở dạng rõ.
 * @returns {Promise<{ publicKeyJwk: object, encPrivateKey: { ct: string, iv: string, salt: string, iterations: number }, walletPrivateKey: Uint8Array }>}
 */
export async function generateUserKeys(passphrase) {
  // extractable = true chỉ trong hàm này: phải xuất khóa bí mật ra byte để bọc. Ra khỏi hàm, bản rõ
  // của khóa bí mật không còn ở đâu cả; lúc dùng thì mở lại bằng unlockPrivateKey (không xuất được).
  const keyPair = await subtle.generateKey(ECDH_P256, true, ['deriveBits']);
  const publicKeyJwk = toPublicJwk(await subtle.exportKey('jwk', keyPair.publicKey));
  // PKCS8: định dạng chuẩn cho khóa bí mật, 138 byte với P-256 (vừa giới hạn 512 byte của server M02).
  const privateKeyBytes = new Uint8Array(await subtle.exportKey('pkcs8', keyPair.privateKey));
  const walletPrivateKey = generateWalletKey();

  const plainBytes = new Uint8Array(WALLET_MARKER.length + WALLET_KEY_BYTES + privateKeyBytes.length);
  plainBytes.set(WALLET_MARKER, 0);
  plainBytes.set(walletPrivateKey, WALLET_MARKER.length);
  plainBytes.set(privateKeyBytes, WALLET_MARKER.length + WALLET_KEY_BYTES);

  const salt = randomBytes(SALT_BYTES);
  const iv = randomBytes(IV_BYTES);
  const wrappingKey = await deriveWrappingKey(passphrase, salt, PBKDF2_ITERATIONS);
  const cipherBytes = await subtle.encrypt({ name: 'AES-GCM', iv }, wrappingKey, plainBytes);
  // Xóa bản rõ khỏi bộ nhớ ngay khi xong, không để nằm chờ bộ dọn rác.
  plainBytes.fill(0);
  privateKeyBytes.fill(0);

  return {
    publicKeyJwk,
    encPrivateKey: {
      ct: bytesToBase64(cipherBytes),
      iv: bytesToBase64(iv),
      salt: bytesToBase64(salt),
      // Lưu số vòng cùng bản mã: sau này tăng số vòng thì khóa cũ vẫn mở được bằng số vòng của nó.
      iterations: PBKDF2_ITERATIONS,
    },
    walletPrivateKey,
  };
}

/**
 * Mở khóa bí mật bằng mật khẩu khóa (M06-R02).
 * Trả CryptoKey với extractable = false: kể cả code của chính trang (hay một đoạn script XSS lọt vào)
 * cũng không gọi exportKey lấy được byte của khóa bí mật; chỉ DÙNG được khóa khi tab còn mở.
 * @throws {WrongPassphraseError} sai mật khẩu khóa (hoặc encPrivateKey bị sửa)
 */
export async function unlockPrivateKey(encPrivateKey, passphrase) {
  return (await unlockUserKeys(encPrivateKey, passphrase)).privateKey;
}

/**
 * Mở cả hai khóa bằng mật khẩu khóa (GĐ11).
 * @returns {Promise<{ privateKey: CryptoKey, walletPrivateKey: Uint8Array | null }>}
 *   walletPrivateKey = null nghĩa là bản mã kiểu cũ, tài khoản chưa có ví trong trình duyệt.
 * @throws {WrongPassphraseError} sai mật khẩu khóa (hoặc encPrivateKey bị sửa)
 */
export async function unlockUserKeys(encPrivateKey, passphrase) {
  const wrappingKey = await deriveWrappingKey(
    passphrase,
    base64ToBytes(encPrivateKey.salt),
    encPrivateKey.iterations,
  );
  let plainBytes;
  try {
    plainBytes = new Uint8Array(
      await subtle.decrypt(
        { name: 'AES-GCM', iv: base64ToBytes(encPrivateKey.iv) },
        wrappingKey,
        base64ToBytes(encPrivateKey.ct),
      ),
    );
  } catch {
    // Sai mật khẩu thì ra khóa AES khác, tag GCM không khớp. Web Crypto chỉ báo OperationError chung
    // chung, nên đổi sang lỗi có tên rõ để giao diện phân biệt với lỗi khác.
    throw new WrongPassphraseError();
  }

  let walletPrivateKey = null;
  let pkcs8Bytes = plainBytes;
  if (hasWalletMarker(plainBytes)) {
    const walletStart = WALLET_MARKER.length;
    // slice (không phải subarray): tạo bản sao riêng để còn xóa được plainBytes bên dưới.
    walletPrivateKey = plainBytes.slice(walletStart, walletStart + WALLET_KEY_BYTES);
    pkcs8Bytes = plainBytes.slice(walletStart + WALLET_KEY_BYTES);
  }
  const privateKey = await subtle.importKey('pkcs8', pkcs8Bytes, ECDH_P256, false, ['deriveBits']);
  plainBytes.fill(0);
  pkcs8Bytes.fill(0);
  return { privateKey, walletPrivateKey };
}

/** Đọc JWK khóa công khai thành CryptoKey (dùng ở fingerprint và ECIES). */
export const importPublicKey = publicKeyJwk =>
  subtle.importKey('jwk', toPublicJwk(publicKeyJwk), ECDH_P256, true, []);

/**
 * Dấu vân tay khóa công khai (M06-R03): SHA-256 của khóa dạng raw (65 byte), lấy 16 byte đầu,
 * hex in hoa, nhóm 4 ký tự. Ví dụ "1A2B 3C4D 5E6F 7081 92A3 B4C5 D6E7 F809".
 * Vì sao cần (mục 9.6): server phân phối khóa công khai, server gian có thể đưa khóa của nó thay khóa
 * đồng nghiệp. Hai người đọc dấu vân tay cho nhau nghe (SC05): khớp thì khóa thật.
 */
export async function fingerprint(publicKeyJwk) {
  const rawPublicKey = await subtle.exportKey('raw', await importPublicKey(publicKeyJwk));
  const digest = new Uint8Array(await subtle.digest('SHA-256', rawPublicKey));
  const hexText = Array.from(digest.subarray(0, 16), byte => byte.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
  return hexText.match(/.{4}/g).join(' ');
}
