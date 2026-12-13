// Kho khóa trong bộ nhớ của tab (M06-R10, mục 9.4).
//
// Giữ: khóa bí mật đã mở bằng mật khẩu khóa, và các khóa nhiệm vụ đã giải. Chỉ là biến JavaScript
// trong module này, KHÔNG ghi xuống bất kỳ bộ nhớ lưu bền nào của trình duyệt (bộ nhớ cục bộ, bộ nhớ
// phiên, cơ sở dữ liệu trình duyệt).
//
// Vì sao: thứ gì ghi xuống bộ nhớ lưu bền thì còn đó sau khi đóng tab, ai dùng chung máy hay một đoạn
// script XSS đều đọc ra được. Giữ trong biến thì đóng tab hay tải lại trang là mất, người dùng nhập
// lại mật khẩu khóa (SC04). Đó là cái giá chấp nhận được cho tài liệu mật.
// Thêm một lớp nữa: khóa trong kho là CryptoKey không xuất được, script lọt vào trang cũng chỉ DÙNG
// được khóa khi tab còn mở, không lấy byte khóa mang đi.
//
// A GĐ6: thêm khóa KÝ (ECDSA P-256), thay khóa ví dạng byte của M07 GĐ11. Khóa ký cũng là CryptoKey
// không xuất được, nên điểm yếu cũ "script XSS đọc được byte khóa ví" không còn.

let myPrivateKey = null;
let mySigningKey = null;
const taskKeysByTaskId = new Map();

/** Chỉ nhận CryptoKey: lỡ truyền chuỗi Base64 của khóa vào đây thì lộ khóa ở dạng đọc được. */
function assertCryptoKey(key) {
  if (!(key instanceof globalThis.CryptoKey)) throw new TypeError('keyStore chỉ nhận CryptoKey');
}

export const keyStore = {
  setPrivateKey(privateKey) {
    assertCryptoKey(privateKey);
    myPrivateKey = privateKey;
  },

  /** null nghĩa là chưa mở khóa: giao diện chuyển sang màn nhập mật khẩu khóa (SC04). */
  getPrivateKey() {
    return myPrivateKey;
  },

  hasPrivateKey() {
    return myPrivateKey !== null;
  },

  /** Khóa ký ECDSA P-256 (A GĐ6). Chỉ nhận CryptoKey, như khóa ECDH. */
  setSigningKey(signingKey) {
    assertCryptoKey(signingKey);
    mySigningKey = signingKey;
  },

  /** null nghĩa là chưa mở khóa (hoặc tài khoản tạo khóa trước GĐ6): không ký được hành động. */
  getSigningKey() {
    return mySigningKey;
  },

  setTaskKey(taskId, taskKey) {
    assertCryptoKey(taskKey);
    taskKeysByTaskId.set(taskId, taskKey);
  },

  /** null nghĩa là chưa giải khóa nhiệm vụ này: gọi unwrapKey với keyWrap của mình rồi setTaskKey. */
  getTaskKey(taskId) {
    return taskKeysByTaskId.get(taskId) ?? null;
  },

  /** Nhiệm vụ kết thúc (chat bị xóa): bỏ khóa của nó khỏi bộ nhớ, không giữ thứ không còn dùng. */
  forgetTaskKey(taskId) {
    taskKeysByTaskId.delete(taskId);
  },

  /** Gọi khi đăng xuất: bỏ mọi khóa. Người dùng sau trên cùng tab không dùng lại được khóa nào. */
  clear() {
    myPrivateKey = null;
    mySigningKey = null;
    taskKeysByTaskId.clear();
  },
};
