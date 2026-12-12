// Kho khóa trên thiết bị (A GĐ9): bản bọc khóa bí mật chỉ nằm trong trình duyệt đã tạo khóa.
//
// Trước GĐ9: bản bọc (encPrivateKey) gửi lên server giữ hộ. Máy nào đăng nhập đúng tài khoản cũng tải
// về được, biết mật khẩu khóa là mở được: máy lạ vào được.
// Từ GĐ9: bản bọc cất ở đây, server chỉ có hai khóa CÔNG KHAI. Muốn đọc nhiệm vụ phải có CẢ thiết bị
// đã tạo khóa LẪN mật khẩu khóa. Máy mới không có bản bọc thì không có gì để mở.
//
// Cất cái gì: đúng bản bọc bằng mật khẩu khóa (PBKDF2 + AES-GCM, keys.js), KHÔNG phải khóa đã mở.
//   - Ai ngồi vào máy này (hay một đoạn script XSS) đọc được bản bọc thì vẫn phải đoán mật khẩu khóa,
//     mỗi lần đoán tốn 310000 vòng PBKDF2.
//   - Khóa đã mở vẫn chỉ nằm trong bộ nhớ tab (keyStore.js), đóng tab là mất.
// Cất kèm hai khóa công khai để màn mở khóa đối chiếu với server: Quản trị viên đã cấp lại khóa (tài
// khoản có khóa mới) thì bản bọc cũ trên máy này không còn đúng, phải báo rõ thay vì mở ra khóa sai.
//
// Cất ở localStorage, theo từng tài khoản (như biên nhận, tasks/receipts.js): bản bọc chỉ vài trăm
// byte, đọc ghi đồng bộ cho gọn. Cái giá phải chấp nhận: xóa dữ liệu trình duyệt, cài lại máy, hay mở
// bằng trình duyệt khác đều tính là thiết bị mới, mất quyền đọc nhiệm vụ cũ.
//
// Vì sao file này nằm NGOÀI client/src/crypto: thư viện mật mã chỉ tính toán, không bao giờ đụng bộ
// nhớ lưu bền (nghiệm thu 5 của M06, test/crypto/acceptance.test.js). Việc cất bản bọc là việc của
// giao diện, như biên nhận ở tasks/receipts.js.
//
// storage truyền vào được (mặc định localStorage) để test chạy trong Node, nơi không có localStorage.

const deviceKeysStorageKey = userId => `taskledger.deviceKeys.${userId}`;

/** Cùng một khóa công khai: so tọa độ điểm (x, y), không so cả JSON vì thứ tự trường có thể khác. */
export const isSamePublicKey = (firstJwk, secondJwk) =>
  Boolean(firstJwk?.x) && firstJwk.x === secondJwk?.x && firstJwk.y === secondJwk?.y;

/**
 * Cất bản bọc của tài khoản trên thiết bị này. Ghi không được (trình duyệt chặn, hết chỗ) thì NÉM LỖI:
 * màn thiết lập phải dừng lại, không được gửi khóa công khai lên server khi máy không giữ được bản bọc.
 * Gửi lên rồi mà máy không giữ được thì tài khoản có khóa nhưng không ai mở được.
 * @param {string} userId
 * @param {{ publicKeyJwk: object, signingPublicKeyJwk: object, encPrivateKey: object }} userKeys
 *   đúng kết quả của generateUserKeys
 */
export function saveDeviceKeys(userId, userKeys, storage = globalThis.localStorage) {
  const { publicKeyJwk, signingPublicKeyJwk, encPrivateKey } = userKeys;
  const storageKey = deviceKeysStorageKey(userId);
  storage.setItem(
    storageKey,
    JSON.stringify({ publicKeyJwk, signingPublicKeyJwk, encPrivateKey, savedAt: Date.now() }),
  );
  // Đọc lại cho chắc: vài trình duyệt (chế độ ẩn danh cũ) nhận setItem mà không ghi gì.
  if (!storage.getItem(storageKey)) throw new Error('Trình duyệt không cho lưu khóa trên thiết bị này.');
}

/** Bản bọc đã cất của tài khoản, hoặc null nếu thiết bị này không có (hay dữ liệu hỏng). */
export function loadDeviceKeys(userId, storage = globalThis.localStorage) {
  try {
    const storedKeys = JSON.parse(storage.getItem(deviceKeysStorageKey(userId)));
    return storedKeys?.encPrivateKey && storedKeys.publicKeyJwk ? storedKeys : null;
  } catch {
    return null;
  }
}

/** Bỏ bản bọc của tài khoản khỏi thiết bị (bản cũ sau khi Quản trị viên cấp lại khóa). */
export function forgetDeviceKeys(userId, storage = globalThis.localStorage) {
  storage.removeItem(deviceKeysStorageKey(userId));
}

/**
 * Tình trạng thiết bị này so với khóa đang dùng trên server.
 * @param {object | null} deviceKeys kết quả loadDeviceKeys
 * @param {{ publicKey: object }} serverKeys kết quả GET /me/keys
 * @returns {'ready' | 'missing' | 'outdated'}
 *   ready     có bản bọc đúng khóa đang dùng: nhập mật khẩu khóa để mở
 *   missing   thiết bị chưa từng tạo khóa cho tài khoản này (máy mới, đã xóa dữ liệu trình duyệt)
 *   outdated  có bản bọc nhưng của khóa cũ (Quản trị viên đã cấp lại khóa, tạo khóa mới ở máy khác)
 */
export function deviceKeyStatus(deviceKeys, serverKeys) {
  if (!deviceKeys) return 'missing';
  return isSamePublicKey(deviceKeys.publicKeyJwk, serverKeys?.publicKey) ? 'ready' : 'outdated';
}
