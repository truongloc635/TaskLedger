// Chính sách mật khẩu đăng nhập (M02-R08). Dùng chung: server kiểm khi đổi mật khẩu, client (M07)
// kiểm trước khi gửi để hiện lỗi ngay trên form.
//
//   passwordProblems('Abc', 'an.nv') → ['TOO_SHORT', 'NO_DIGIT', 'NO_SPECIAL']   ([] là hợp lệ)

export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 128; // giới hạn trên để argon2 không phải băm chuỗi khổng lồ

// Thông báo tiếng Việt cho từng lỗi, giao diện hiển thị theo mã
export const PASSWORD_RULES = Object.freeze({
  TOO_SHORT: `Tối thiểu ${PASSWORD_MIN} ký tự`,
  TOO_LONG: `Tối đa ${PASSWORD_MAX} ký tự`,
  NO_UPPER: 'Có ít nhất một chữ hoa',
  NO_LOWER: 'Có ít nhất một chữ thường',
  NO_DIGIT: 'Có ít nhất một chữ số',
  NO_SPECIAL: 'Có ít nhất một ký tự đặc biệt',
  CONTAINS_USERNAME: 'Không chứa tên đăng nhập',
});

/** Trả danh sách mã lỗi (rỗng nếu hợp lệ). Chữ hoa, chữ thường tính cả chữ có dấu tiếng Việt. */
export function passwordProblems(password, username = '') {
  if (typeof password !== 'string') return ['TOO_SHORT'];
  const problems = [];
  // Đếm theo ký tự (code point), không theo đơn vị UTF-16
  const length = [...password].length;
  if (length < PASSWORD_MIN) problems.push('TOO_SHORT');
  if (length > PASSWORD_MAX) problems.push('TOO_LONG');
  if (!/\p{Lu}/u.test(password)) problems.push('NO_UPPER');
  if (!/\p{Ll}/u.test(password)) problems.push('NO_LOWER');
  if (!/\p{N}/u.test(password)) problems.push('NO_DIGIT');
  if (!/[^\p{L}\p{N}]/u.test(password)) problems.push('NO_SPECIAL');
  if (username && password.toLowerCase().includes(String(username).toLowerCase())) {
    problems.push('CONTAINS_USERNAME');
  }
  return problems;
}
