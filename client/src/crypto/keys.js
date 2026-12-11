// Khóa người dùng ECDH P-256, bọc bằng mật khẩu khóa (M06-R01, R02, R03, mục 9.4).
//
// Luồng (SC03): lần đầu đăng nhập, trình duyệt sinh cặp khóa. Khóa CÔNG KHAI gửi lên server để người
// khác bọc khóa nhiệm vụ cho mình. Khóa BÍ MẬT cũng gửi lên server, nhưng đã bị khóa bằng "mật khẩu
// khóa" (khác mật khẩu đăng nhập). Server giữ hộ mà không mở được; người dùng đổi máy vẫn tải về được.
//
// Vì sao PBKDF2 310000 vòng: server bị lộ thì kẻ tấn công có encPrivateKey và đoán mật khẩu khóa
// offline. Mỗi lần đoán phải chạy 310000 vòng SHA-256 (mức OWASP khuyến nghị), đoán chậm đi chừng ấy lần.
// Salt 16 byte ngẫu nhiên: hai người cùng mật khẩu vẫn ra hai khóa khác nhau, không dùng được bảng tính sẵn.
import { bytesToBase64, base64ToBytes, textToBytes, randomBytes } from './encoding.js';
import { IV_BYTES } from './symmetric.js';

const subtle = globalThis.crypto.subtle;

export const PBKDF2_ITERATIONS = 310_000;
const SALT_BYTES = 16;
const ECDH_P256 = { name: 'ECDH', namedCurve: 'P-256' };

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
 * @returns {Promise<{ publicKeyJwk: object, encPrivateKey: { ct: string, iv: string, salt: string, iterations: number } }>}
 */
export async function generateUserKeys(passphrase) {
  // extractable = true chỉ trong hàm này: phải xuất khóa bí mật ra byte để bọc. Ra khỏi hàm, bản rõ
  // của khóa bí mật không còn ở đâu cả; lúc dùng thì mở lại bằng unlockPrivateKey (không xuất được).
  const keyPair = await subtle.generateKey(ECDH_P256, true, ['deriveBits']);
  const publicKeyJwk = toPublicJwk(await subtle.exportKey('jwk', keyPair.publicKey));
  // PKCS8: định dạng chuẩn cho khóa bí mật, 138 byte với P-256 (vừa giới hạn 512 byte của server M02).
  const privateKeyBytes = await subtle.exportKey('pkcs8', keyPair.privateKey);

  const salt = randomBytes(SALT_BYTES);
  const iv = randomBytes(IV_BYTES);
  const wrappingKey = await deriveWrappingKey(passphrase, salt, PBKDF2_ITERATIONS);
  const cipherBytes = await subtle.encrypt({ name: 'AES-GCM', iv }, wrappingKey, privateKeyBytes);

  return {
    publicKeyJwk,
    encPrivateKey: {
      ct: bytesToBase64(cipherBytes),
      iv: bytesToBase64(iv),
      salt: bytesToBase64(salt),
      // Lưu số vòng cùng bản mã: sau này tăng số vòng thì khóa cũ vẫn mở được bằng số vòng của nó.
      iterations: PBKDF2_ITERATIONS,
    },
  };
}

/**
 * Mở khóa bí mật bằng mật khẩu khóa (M06-R02).
 * Trả CryptoKey với extractable = false: kể cả code của chính trang (hay một đoạn script XSS lọt vào)
 * cũng không gọi exportKey lấy được byte của khóa bí mật; chỉ DÙNG được khóa khi tab còn mở.
 * @throws {WrongPassphraseError} sai mật khẩu khóa (hoặc encPrivateKey bị sửa)
 */
export async function unlockPrivateKey(encPrivateKey, passphrase) {
  const wrappingKey = await deriveWrappingKey(
    passphrase,
    base64ToBytes(encPrivateKey.salt),
    encPrivateKey.iterations,
  );
  let privateKeyBytes;
  try {
    privateKeyBytes = await subtle.decrypt(
      { name: 'AES-GCM', iv: base64ToBytes(encPrivateKey.iv) },
      wrappingKey,
      base64ToBytes(encPrivateKey.ct),
    );
  } catch {
    // Sai mật khẩu thì ra khóa AES khác, tag GCM không khớp. Web Crypto chỉ báo OperationError chung
    // chung, nên đổi sang lỗi có tên rõ để giao diện phân biệt với lỗi khác.
    throw new WrongPassphraseError();
  }
  return subtle.importKey('pkcs8', privateKeyBytes, ECDH_P256, false, ['deriveBits']);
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
