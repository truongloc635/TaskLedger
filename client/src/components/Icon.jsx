// Giao diện 2.0: icon Material Symbols (font tự host, đã cắt gọn, xem index.css). `name` là tên icon của
// Google, ví dụ "lock", "person", "verified_user".
//
// Font đã cắt bỏ ligature (gõ chữ "lock" ra ổ khóa) để nhỏ gọn, nên Icon tra mã Unicode riêng của từng
// icon trong iconCodepoints.json rồi hiện đúng ký tự đó. Tên không có trong bảng nghĩa là icon mới chưa
// được thêm vào font: chạy lại python scripts/subset-icons.py (test icons.test.js cũng sẽ báo).
//
// aria-hidden: icon chỉ để trang trí, chữ bên cạnh mới là nội dung cho trình đọc màn hình; không ẩn thì
// máy đọc đọc một ký tự lạ vô nghĩa.
import ICON_CODEPOINTS from './iconCodepoints.json';

export function Icon({ name, filled = false, className = '' }) {
  const codepointHex = ICON_CODEPOINTS[name];
  if (!codepointHex && import.meta.env.DEV)
    console.warn(`Icon "${name}" chưa có trong font, chạy scripts/subset-icons.py`);
  return (
    <span
      className={`material-symbols-outlined ${filled ? 'icon-fill' : ''} ${className}`}
      aria-hidden="true"
    >
      {codepointHex ? String.fromCodePoint(parseInt(codepointHex, 16)) : ''}
    </span>
  );
}
