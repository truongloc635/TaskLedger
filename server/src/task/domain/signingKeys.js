// Chọn khóa ký CÒN HIỆU LỰC lúc ghi một dòng nhật ký (A GĐ10, task/domain). Hàm thuần.
//
// Người dùng được Quản trị viên cấp lại khóa thì khóa cũ "thôi dùng" từ lúc đó (retired_at). Các dòng
// nhật ký ghi TRƯỚC lúc thôi dùng phải được kiểm bằng khóa cũ, nếu không chữ ký cũ sẽ bị báo sai oan.
//
// Cách chọn (giữ đúng câu SQL trước GĐ1d): trong các khóa đã thôi dùng của người làm, lấy khóa thôi
// dùng SỚM NHẤT sau thời điểm ghi dòng; không có thì khóa hiện tại. Khóa thôi dùng đó không có khóa ký
// (tài khoản tạo khóa trước GĐ6) thì cũng lấy khóa hiện tại, như COALESCE của SQL cũ.

/**
 * @param {{ current: object|null, retired: { signingPublicKey: object|null, retiredAt: Date }[] } | undefined} history
 *        retired phải xếp theo retiredAt tăng dần (danh bạ trả đúng thứ tự này)
 * @param {Date} createdAt thời điểm ghi dòng nhật ký
 * @returns {object|null} khóa ký công khai (JWK) hoặc null
 */
export function signingKeyAt(history, createdAt) {
  if (!history) return null; // tài khoản không còn và không có khóa cũ nào
  const retiredAfter = history.retired.find(retiredKey => retiredKey.retiredAt > createdAt);
  return retiredAfter?.signingPublicKey ?? history.current;
}
