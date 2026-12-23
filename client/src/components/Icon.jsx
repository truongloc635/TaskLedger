// Giao diện 2.0: icon Material Symbols (font tự host, xem index.css). `name` là tên icon của Google,
// ví dụ "lock", "person", "verified_user". aria-hidden: icon chỉ để trang trí, chữ bên cạnh mới là nội
// dung cho trình đọc màn hình; không ẩn thì máy đọc đọc to chữ "lock" vô nghĩa.

export function Icon({ name, filled = false, className = '' }) {
  return (
    <span
      className={`material-symbols-outlined ${filled ? 'icon-fill' : ''} ${className}`}
      aria-hidden="true"
    >
      {name}
    </span>
  );
}
