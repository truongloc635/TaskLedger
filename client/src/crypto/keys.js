// Khóa người dùng ECDH P-256, bọc bằng mật khẩu khóa (M06-R01, R02, R03, mục 9.4).
//
// Luồng (SC03): lần đầu đăng nhập, trình duyệt sinh cặp khóa. Khóa CÔNG KHAI gửi lên server để người
// khác bọc khóa nhiệm vụ cho mình. Khóa BÍ MẬT bị khóa bằng "mật khẩu khóa" (khác mật khẩu đăng nhập).
// A GĐ9: bản bọc đó KHÔNG lên server nữa, chỉ cất trên thiết bị đã tạo khóa (client/src/deviceKeys.js).
// Máy khác không có bản bọc nên không mở được, dù biết mật khẩu khóa. File này vẫn chỉ tính toán,
// không cất gì: chỗ cất là việc của deviceKeys.js.
//
// Vì sao PBKDF2 310000 vòng: server bị lộ thì kẻ tấn công có encPrivateKey và đoán mật khẩu khóa
// offline. Mỗi lần đoán phải chạy 310000 vòng SHA-256 (mức OWASP khuyến nghị), đoán chậm đi chừng ấy lần.
// Salt 16 byte ngẫu nhiên: hai người cùng mật khẩu vẫn ra hai khóa khác nhau, không dùng được bảng tính sẵn.
//
// A GĐ6: thêm KHÓA KÝ ECDSA P-256 (thay khóa ví blockchain secp256k1 của M07 GĐ11). Mỗi hành động trên
// nhiệm vụ được ký bằng khóa này; khóa chỉ mở được bằng mật khẩu khóa của chính người dùng, nên chữ ký
// chứng minh "chính người này đã làm" (chống chối bỏ), server không ký thay được.
// Bản rõ trước khi mã hóa có dạng:
//   "TLS1" (4 byte đánh dấu) || độ dài khóa ECDH (2 byte) || khóa ECDH PKCS8 || khóa ký PKCS8
// Vì sao gộp chung một bản mã: một mật khẩu khóa mở cả hai, server không phải giữ thêm bản mã nào.
// Hai khóa vẫn ĐỘC LẬP (không suy ra nhau): khóa ECDH để mã hóa, khóa ký để ký.
// Hơn hẳn khóa ví cũ: Web Crypto hỗ trợ ECDSA P-256, nên khóa ký cũng là CryptoKey KHÔNG XUẤT ĐƯỢC.
// Script XSS lọt vào tab chỉ DÙNG được khóa khi tab mở, không lấy được byte khóa mang đi.
// Bản mã kiểu cũ vẫn mở được (khóa ECDH vẫn dùng được), nhưng không có khóa ký:
//   - chỉ có PKCS8 (trước M07 GĐ11), hoặc
//   - "TLW1" || khóa ví 32 byte || PKCS8 (M07 GĐ11 đến A GĐ5): bỏ qua khóa ví.
import { bytesToBase64, base64ToBytes, textToBytes, randomBytes } from './encoding.js';
import { IV_BYTES } from './symmetric.js';

const subtle = globalThis.crypto.subtle;

export const PBKDF2_ITERATIONS = 310_000;
const SALT_BYTES = 16;
const ECDH_P256 = { name: 'ECDH', namedCurve: 'P-256' };

const ECDSA_P256 = { name: 'ECDSA', namedCurve: 'P-256' };

// Dấu đánh dấu bản rõ có kèm khóa ký (chữ "TLS1" = TaskLedger Signing phiên bản 1).
const SIGNING_MARKER = new Uint8Array([0x54, 0x4c, 0x53, 0x31]);
// Dấu của bản mã kiểu M07 GĐ11 (có khóa ví), chỉ còn dùng để ĐỌC bản mã cũ.
const LEGACY_WALLET_MARKER = new Uint8Array([0x54, 0x4c, 0x57, 0x31]);
const LEGACY_WALLET_KEY_BYTES = 32;

const startsWith = (bytes, marker) =>
  bytes.length > marker.length && marker.every((markerByte, index) => bytes[index] === markerByte);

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
 * Sinh cặp khóa mã hóa và cặp khóa ký mới, bọc cả hai khóa bí mật bằng mật khẩu khóa (M06-R01, A GĐ6).
 * @param {string} passphrase
 * @returns {Promise<{ publicKeyJwk: object, signingPublicKeyJwk: object,
 *   encPrivateKey: { ct: string, iv: string, salt: string, iterations: number } }>}
 */
export async function generateUserKeys(passphrase) {
  // extractable = true chỉ trong hàm này: phải xuất khóa bí mật ra byte để bọc. Ra khỏi hàm, bản rõ
  // của khóa bí mật không còn ở đâu cả; lúc dùng thì mở lại bằng unlockUserKeys (không xuất được).
  const encryptionKeyPair = await subtle.generateKey(ECDH_P256, true, ['deriveBits']);
  const signingKeyPair = await subtle.generateKey(ECDSA_P256, true, ['sign', 'verify']);
  const publicKeyJwk = toPublicJwk(await subtle.exportKey('jwk', encryptionKeyPair.publicKey));
  const signingPublicKeyJwk = toPublicJwk(await subtle.exportKey('jwk', signingKeyPair.publicKey));
  // PKCS8: định dạng chuẩn cho khóa bí mật, 138 byte với P-256. Hai khóa cộng phần đầu là khoảng 282
  // byte, vừa giới hạn 512 byte của server (M02).
  const encryptionPkcs8 = new Uint8Array(await subtle.exportKey('pkcs8', encryptionKeyPair.privateKey));
  const signingPkcs8 = new Uint8Array(await subtle.exportKey('pkcs8', signingKeyPair.privateKey));

  const headerBytes = SIGNING_MARKER.length + 2;
  const plainBytes = new Uint8Array(headerBytes + encryptionPkcs8.length + signingPkcs8.length);
  plainBytes.set(SIGNING_MARKER, 0);
  // 2 byte độ dài khóa ECDH (big-endian), để lúc mở biết chỗ cắt giữa hai khóa.
  plainBytes[SIGNING_MARKER.length] = encryptionPkcs8.length >> 8;
  plainBytes[SIGNING_MARKER.length + 1] = encryptionPkcs8.length & 0xff;
  plainBytes.set(encryptionPkcs8, headerBytes);
  plainBytes.set(signingPkcs8, headerBytes + encryptionPkcs8.length);

  const salt = randomBytes(SALT_BYTES);
  const iv = randomBytes(IV_BYTES);
  const wrappingKey = await deriveWrappingKey(passphrase, salt, PBKDF2_ITERATIONS);
  const cipherBytes = await subtle.encrypt({ name: 'AES-GCM', iv }, wrappingKey, plainBytes);
  // Xóa bản rõ khỏi bộ nhớ ngay khi xong, không để nằm chờ bộ dọn rác.
  plainBytes.fill(0);
  encryptionPkcs8.fill(0);
  signingPkcs8.fill(0);

  return {
    publicKeyJwk,
    signingPublicKeyJwk,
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
  return (await unlockUserKeys(encPrivateKey, passphrase)).privateKey;
}

/**
 * Mở cả hai khóa bằng mật khẩu khóa (A GĐ6). Cả hai là CryptoKey KHÔNG xuất được.
 * @returns {Promise<{ privateKey: CryptoKey, signingKey: CryptoKey | null }>}
 *   signingKey = null nghĩa là bản mã kiểu cũ: đọc nhiệm vụ được, nhưng chưa ký được hành động.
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

  let encryptionPkcs8;
  let signingPkcs8 = null;
  if (startsWith(plainBytes, SIGNING_MARKER)) {
    const headerBytes = SIGNING_MARKER.length + 2;
    const encryptionLength = (plainBytes[SIGNING_MARKER.length] << 8) | plainBytes[SIGNING_MARKER.length + 1];
    // slice (không phải subarray): tạo bản sao riêng để còn xóa được plainBytes bên dưới.
    encryptionPkcs8 = plainBytes.slice(headerBytes, headerBytes + encryptionLength);
    signingPkcs8 = plainBytes.slice(headerBytes + encryptionLength);
  } else if (startsWith(plainBytes, LEGACY_WALLET_MARKER)) {
    encryptionPkcs8 = plainBytes.slice(LEGACY_WALLET_MARKER.length + LEGACY_WALLET_KEY_BYTES);
  } else {
    encryptionPkcs8 = plainBytes.slice();
  }

  const privateKey = await subtle.importKey('pkcs8', encryptionPkcs8, ECDH_P256, false, ['deriveBits']);
  const signingKey = signingPkcs8
    ? await subtle.importKey('pkcs8', signingPkcs8, ECDSA_P256, false, ['sign'])
    : null;
  plainBytes.fill(0);
  encryptionPkcs8.fill(0);
  signingPkcs8?.fill(0);
  return { privateKey, signingKey };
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
