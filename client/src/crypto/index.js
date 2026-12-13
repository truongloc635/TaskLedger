// Cửa vào duy nhất của thư viện mật mã (M06). Giao diện (M07) và script tấn công (M10) chỉ import từ
// file này: '../crypto/index.js'. Các file bên trong có thể đổi cách sắp xếp mà không ảnh hưởng ai.
//
// Mọi dữ liệu nhị phân vào/ra là Base64 chuẩn (M06-R11). Khóa trong bộ nhớ là CryptoKey.

// Khóa người dùng (R01–R03)
export {
  generateUserKeys,
  unlockPrivateKey,
  unlockUserKeys,
  fingerprint,
  WrongPassphraseError,
  PBKDF2_ITERATIONS,
} from './keys.js';

// Khóa nhiệm vụ, ECIES, bài nộp gửi riêng Lãnh đạo (R04, R07)
export {
  newTaskKey,
  wrapKeyFor,
  unwrapKey,
  taskKeyInfo,
  encryptForLeader,
  decryptFromStaff,
} from './ecies.js';

// Ký hành động trên nhiệm vụ bằng khóa ký ECDSA P-256 (A GĐ6)
export { signTaskAction, verifyEcdsaSignature } from './signing.js';

// Văn bản, AAD chat, nonce (R05, R06)
export { encryptText, decryptText, chatAad, newNonce } from './symmetric.js';

// File đính kèm (R08)
export { encryptFile, decryptFile, FileTooLargeError, MAX_FILE_BYTES } from './files.js';

// Quét mẫu XSS sau giải mã (R09) và kho khóa trong bộ nhớ (R10)
export { scanXss } from './xss.js';
export { keyStore } from './keyStore.js';

// Đổi byte và Base64, khi giao diện cần tự xử lý dữ liệu nhị phân (R11)
export { bytesToBase64, base64ToBytes } from './encoding.js';
