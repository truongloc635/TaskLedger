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
// M07 GĐ11: thêm khóa ví (32 byte secp256k1) thay cho MetaMask. Web Crypto KHÔNG hỗ trợ secp256k1,
// nên khóa ví phải giữ dạng byte, không bọc được thành CryptoKey "không xuất được" như khóa ECDH.
// Đây là điểm yếu đã chấp nhận (ghi trong client/README.md): script XSS lọt vào tab đang mở đọc được
// khóa ví. Bù lại bằng CSP chặn script lạ, React hiển thị văn bản thuần, và khóa chỉ sống tới khi
// đóng tab, đăng xuất hay tải lại trang.

let myPrivateKey = null;
let myWalletPrivateKey = null;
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

  /** Khóa ví 32 byte. Lưu BẢN SAO để nơi gọi xóa mảng của mình mà không ảnh hưởng kho. */
  setWalletPrivateKey(walletPrivateKey) {
    if (!(walletPrivateKey instanceof Uint8Array) || walletPrivateKey.length !== 32) {
      throw new TypeError('Khóa ví phải là Uint8Array 32 byte');
    }
    myWalletPrivateKey = walletPrivateKey.slice();
  },

  /** null nghĩa là chưa mở khóa (hoặc tài khoản chưa có ví): giao diện không ký được giao dịch. */
  getWalletPrivateKey() {
    return myWalletPrivateKey;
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
    // Ghi đè số 0 trước khi bỏ: bản byte cũ không còn nằm trong bộ nhớ chờ bộ dọn rác.
    myWalletPrivateKey?.fill(0);
    myWalletPrivateKey = null;
    taskKeysByTaskId.clear();
  },
};
