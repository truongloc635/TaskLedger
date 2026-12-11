// ECIES: mã hóa tới KHÓA CÔNG KHAI của một người (M06-R04, R07, mục 9.4).
//
// Vấn đề: Lãnh đạo sinh một khóa nhiệm vụ, cần gửi cho 10 thành viên qua server mà server không đọc
// được. Mỗi người chỉ có khóa công khai trên server. ECIES làm như sau với từng người nhận:
//   1. Sinh một cặp khóa ECDH TẠM (ephemeral), dùng đúng một lần rồi bỏ.
//   2. ECDH(khóa tạm bí mật, khóa công khai người nhận) ra một bí mật chung 32 byte. Người nhận tính
//      lại đúng bí mật đó bằng ECDH(khóa bí mật của mình, khóa tạm công khai = ephPub).
//   3. HKDF-SHA256 biến bí mật chung thành khóa AES-256-GCM. info gắn mục đích và danh tính vào khóa:
//      "task-key:{taskId}:{userId}". Bản bọc của A gắn với đúng (nhiệm vụ, A); server đem bản bọc sang
//      nhiệm vụ khác hay đưa cho người khác thì ra khóa AES khác, giải mã thất bại.
//   4. AES-GCM mã hóa dữ liệu. Kết quả { ct, iv, ephPub } là đủ để người nhận giải; không có gì bí mật.
// Khóa tạm mới mỗi lần nên hai bản bọc cho cùng một người cũng không giống nhau.
import { bytesToBase64, base64ToBytes, textToBytes, bytesToText, randomBytes } from './encoding.js';
import { IV_BYTES } from './symmetric.js';
import { importPublicKey } from './keys.js';

const subtle = globalThis.crypto.subtle;
const ECDH_P256 = { name: 'ECDH', namedCurve: 'P-256' };

/** Salt của HKDF: 32 byte 0 theo mục 9.4. Bí mật ECDH đã ngẫu nhiên sẵn, info mới là phần phân biệt. */
const HKDF_SALT = new Uint8Array(32);

/** info khi bọc khóa nhiệm vụ cho một người. */
export const taskKeyInfo = (taskId, userId) => `task-key:${taskId}:${userId}`;

/** info khi Nhân viên mã hóa bài nộp gửi riêng Lãnh đạo. */
export const submissionInfo = taskId => `submission:${taskId}`;

/** ECDH ra bí mật chung rồi HKDF ra khóa AES-GCM. Hai phía (người gửi, người nhận) gọi cùng hàm. */
async function deriveEciesKey(myPrivateKey, otherPublicKey, info) {
  const sharedSecret = await subtle.deriveBits({ name: 'ECDH', public: otherPublicKey }, myPrivateKey, 256);
  const hkdfKey = await subtle.importKey('raw', sharedSecret, 'HKDF', false, ['deriveKey']);
  return subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: HKDF_SALT, info: textToBytes(info) },
    hkdfKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/** Mã hóa byte tới khóa công khai người nhận. @returns {{ ct, iv, ephPub }} */
async function eciesEncrypt(recipientPublicJwk, plainBytes, info) {
  // importPublicKey kiểm điểm có nằm trên đường cong P-256 không. Khóa công khai rác (tấn công
  // "invalid curve" để dò khóa bí mật) bị từ chối ngay ở đây.
  const recipientPublicKey = await importPublicKey(recipientPublicJwk);
  const ephemeralKeyPair = await subtle.generateKey(ECDH_P256, true, ['deriveBits']);
  const aesKey = await deriveEciesKey(ephemeralKeyPair.privateKey, recipientPublicKey, info);

  const iv = randomBytes(IV_BYTES);
  const cipherBytes = await subtle.encrypt({ name: 'AES-GCM', iv }, aesKey, plainBytes);
  const { kty, crv, x, y } = await subtle.exportKey('jwk', ephemeralKeyPair.publicKey);
  return { ct: bytesToBase64(cipherBytes), iv: bytesToBase64(iv), ephPub: { kty, crv, x, y } };
}

/** Giải bản ECIES bằng khóa bí mật của mình. Sai người nhận, sai info, bản mã bị sửa: đều ném lỗi. */
async function eciesDecrypt(myPrivateKey, encrypted, info) {
  const ephemeralPublicKey = await importPublicKey(encrypted.ephPub);
  const aesKey = await deriveEciesKey(myPrivateKey, ephemeralPublicKey, info);
  return subtle.decrypt(
    { name: 'AES-GCM', iv: base64ToBytes(encrypted.iv) },
    aesKey,
    base64ToBytes(encrypted.ct),
  );
}

// ---------- Khóa nhiệm vụ (R04) ----------

/**
 * Khóa nhiệm vụ mới: AES-256-GCM ngẫu nhiên, Lãnh đạo sinh khi giao nhiệm vụ.
 * extractable = true vì Lãnh đạo phải xuất ra byte để bọc cho từng người. Bản người nhận mở ra
 * (unwrapKey) thì không xuất được.
 */
export const newTaskKey = () =>
  subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);

/**
 * Bọc khóa nhiệm vụ cho một người (M06-R04).
 * @param {CryptoKey} taskKey
 * @param {object} recipientPublicJwk khóa công khai người nhận (từ server)
 * @param {string} info taskKeyInfo(taskId, userId của NGƯỜI NHẬN)
 * @returns {Promise<{ ct: string, iv: string, ephPub: object }>} ct = 32 byte khóa + 16 byte tag
 */
export async function wrapKeyFor(taskKey, recipientPublicJwk, info) {
  const rawTaskKey = await subtle.exportKey('raw', taskKey);
  return eciesEncrypt(recipientPublicJwk, rawTaskKey, info);
}

/**
 * Mở bản bọc của chính mình, ra khóa nhiệm vụ không xuất được.
 * @param {{ ct, iv, ephPub }} wrap
 * @param {CryptoKey} myPrivateKey từ unlockPrivateKey
 * @param {string} info taskKeyInfo(taskId, userId của MÌNH)
 */
export async function unwrapKey(wrap, myPrivateKey, info) {
  const rawTaskKey = await eciesDecrypt(myPrivateKey, wrap, info);
  return subtle.importKey('raw', rawTaskKey, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

// ---------- Bài nộp gửi riêng Lãnh đạo (R07) ----------

/**
 * Nhân viên mã hóa bài nộp tới khóa công khai của Lãnh đạo (M06-R07).
 * Không dùng khóa nhiệm vụ như form giao: mọi thành viên đều có khóa nhiệm vụ, dùng nó thì đồng nghiệp
 * đọc được bài nộp của nhau. Mã tới khóa công khai Lãnh đạo thì chỉ Lãnh đạo mở được; ngay cả người nộp
 * cũng không giữ bản sao để mở lại (mục 9.4).
 * Khác tài liệu: thêm tham số taskId, vì info "submission:{taskId}" cần mã nhiệm vụ.
 * @param {object} leaderPublicJwk
 * @param {object} submissionContent nội dung bài nộp (văn bản, danh sách file kèm khóa file...)
 * @param {string} taskId
 */
export function encryptForLeader(leaderPublicJwk, submissionContent, taskId) {
  return eciesEncrypt(
    leaderPublicJwk,
    textToBytes(JSON.stringify(submissionContent)),
    submissionInfo(taskId),
  );
}

/** Lãnh đạo mở bài nộp, trả lại đúng đối tượng Nhân viên đã mã hóa. */
export async function decryptFromStaff(myPrivateKey, encrypted, taskId) {
  const plainBytes = await eciesDecrypt(myPrivateKey, encrypted, submissionInfo(taskId));
  return JSON.parse(bytesToText(plainBytes));
}
