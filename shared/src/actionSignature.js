// CÂU ĐƯỢC KÝ của mỗi hành động (A GĐ6). Dùng chung: trình duyệt dựng câu này rồi ký bằng khóa ký
// của người dùng; server dựng LẠI đúng câu này từ dữ liệu NÓ tự tính rồi kiểm chữ ký.
//
// Vì sao cần chữ ký khi đã có chuỗi hash (GĐ5): chuỗi hash chứng minh nhật ký KHÔNG BỊ SỬA sau khi
// ghi, nhưng không chứng minh được AI đã làm. Server (hay kẻ chiếm được server) vẫn có thể tự ghi
// một dòng "Nhân viên A đã nộp bài" rồi tính hash hợp lệ. Có chữ ký thì phải có khóa ký bí mật của A,
// mà khóa đó chỉ mở được bằng mật khẩu khóa của A, trong trình duyệt của A. Server không có.
// Đây là vai trò "người dùng tự ký giao dịch bằng ví" của bản blockchain cũ, giờ làm bằng WebCrypto.
//
// Thuật toán: ECDSA trên đường cong P-256, băm SHA-256. Chữ ký dạng IEEE P1363 (r ‖ s, 64 byte) vì đó
// là dạng Web Crypto trả ra; server Node kiểm với dsaEncoding 'ieee-p1363'.
import { canonicalJson } from './canonicalJson.js';
import { ZERO_HASH } from './hash.js';

/** Chữ ký quá hạn bao lâu thì server không nhận (chống đem chữ ký cũ ra dùng lại). */
export const SIGNATURE_MAX_AGE_MS = 5 * 60 * 1000;

/**
 * Hoàn thành và Hủy: dataHash ghi vào nhật ký là chatDigest, mà chatDigest chỉ tính được SAU KHI server
 * khóa phòng chat, lúc trình duyệt đã ký xong. Nên với hai hành động này người dùng ký 32 byte 0, nghĩa
 * là "tôi đồng ý đóng nhiệm vụ này"; chatDigest được bảo vệ bằng chuỗi hash và biên nhận (GĐ7).
 */
const ACTIONS_SIGNED_WITHOUT_DATA = new Set(['complete', 'cancel']);

/** dataHash nằm trong câu được ký, suy ra từ dataHash của dòng nhật ký. */
export function signedDataHashFor(action, dataHash) {
  return ACTIONS_SIGNED_WITHOUT_DATA.has(action) ? ZERO_HASH : dataHash.toLowerCase();
}

/**
 * Câu được ký (chuỗi JSON chuẩn, đem mã hóa UTF-8 rồi ký):
 *   { purpose, v, taskId, action, actorId, dataHash, signedAt }
 *
 * - purpose: chữ cố định. Không có nó thì một chữ ký dùng cho việc khác (sau này có thêm) có thể bị
 *   đem sang dùng làm chữ ký hành động nhiệm vụ.
 * - actorId: chính người ký. Server lấy từ PHIÊN đăng nhập, không lấy từ body: chữ ký của A không thể
 *   được nộp dưới tên B.
 * - signedAt: thời điểm ký (ISO, có mili giây). Server từ chối chữ ký cũ hơn SIGNATURE_MAX_AGE_MS.
 *
 * @returns {string}
 */
export function buildActionStatement({ taskId, action, actorId, dataHash, signedAt }) {
  return canonicalJson({
    purpose: 'taskledger.task-action',
    v: 1,
    taskId: taskId.toLowerCase(),
    action,
    actorId: actorId.toLowerCase(),
    dataHash: signedDataHashFor(action, dataHash),
    signedAt: new Date(signedAt).toISOString(),
  });
}
