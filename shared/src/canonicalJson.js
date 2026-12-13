/**
 * JSON chuẩn dùng để tính hash (mục 8 tài liệu thiết kế):
 * khóa sắp theo bảng chữ cái ở mọi cấp, không khoảng trắng, UTF-8.
 * Client và server PHẢI dùng chung hàm này, nếu không hai bên tính ra hai hash khác nhau.
 */
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number' && !Number.isFinite(value))
      throw new TypeError('Không hỗ trợ NaN hoặc Infinity');
    if (value === undefined) throw new TypeError('Không hỗ trợ undefined');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  const keys = Object.keys(value)
    .filter(k => value[k] !== undefined)
    .sort();
  return '{' + keys.map(k => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}';
}
