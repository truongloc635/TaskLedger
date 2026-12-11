// Đổi qua lại giữa byte và chuỗi (M06-R11).
//
// Mọi dữ liệu nhị phân (bản mã, IV, salt, khóa thô) đi ra khỏi thư viện này đều là Base64 CHUẨN
// (bảng chữ A-Z a-z 0-9 + /, có dấu = ở cuối), vì server (M05) kiểm bằng đúng regex đó và giải bằng
// Buffer.from(text, 'base64'). Dùng Base64URL (- và _) thì server báo "Phải là chuỗi base64".
//
// Chỉ dùng btoa/atob và TextEncoder: có sẵn cả trong trình duyệt lẫn Node 20+, nên cùng một file chạy
// được ở giao diện (M07) và ở script tấn công (M10). Không dùng Buffer vì trình duyệt không có.

/**
 * btoa chỉ nhận "chuỗi nhị phân" (mỗi ký tự một byte). Ghép cả file 10 MB thành một chuỗi bằng
 * String.fromCharCode(...bytes) sẽ vượt giới hạn số tham số của hàm và ném RangeError, nên ghép
 * theo từng khúc 32 KB.
 */
const CHUNK_SIZE = 0x8000;

/** @param {ArrayBuffer | Uint8Array} bytes */
export function bytesToBase64(bytes) {
  const byteArray = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binaryText = '';
  for (let offset = 0; offset < byteArray.length; offset += CHUNK_SIZE) {
    binaryText += String.fromCharCode(...byteArray.subarray(offset, offset + CHUNK_SIZE));
  }
  return btoa(binaryText);
}

/** @param {string} base64Text @returns {Uint8Array} */
export function base64ToBytes(base64Text) {
  const binaryText = atob(base64Text);
  const byteArray = new Uint8Array(binaryText.length);
  for (let index = 0; index < binaryText.length; index++) byteArray[index] = binaryText.charCodeAt(index);
  return byteArray;
}

/** Văn bản (kể cả tiếng Việt có dấu) đổi sang byte UTF-8 trước khi mã hóa. */
export const textToBytes = text => new TextEncoder().encode(text);

export const bytesToText = bytes => new TextDecoder().decode(bytes);

/** getRandomValues chỉ cho tối đa 65536 byte mỗi lần gọi (quá thì ném QuotaExceededError). */
const MAX_RANDOM_BYTES_PER_CALL = 65536;

/** Byte ngẫu nhiên từ bộ sinh số ngẫu nhiên mật mã của hệ điều hành (không dùng Math.random). */
export function randomBytes(length) {
  const byteArray = new Uint8Array(length);
  for (let offset = 0; offset < length; offset += MAX_RANDOM_BYTES_PER_CALL) {
    globalThis.crypto.getRandomValues(byteArray.subarray(offset, offset + MAX_RANDOM_BYTES_PER_CALL));
  }
  return byteArray;
}
