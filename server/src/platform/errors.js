// Lỗi nghiệp vụ (GĐ1b microservice). Dùng ở lớp domain và application.
//
// Vì sao không dùng thẳng httpError(409, ...): domain và application không được biết mình đang chạy
// sau HTTP (có thể là WebSocket, job định kỳ, hay sau này là một service khác gọi sang). Chúng chỉ
// nói lỗi THUỘC LOẠI GÌ: "không tìm thấy", "xung đột"... Lớp present (errorHandler ở platform/http.js)
// mới đổi loại lỗi thành mã HTTP.
//
//   throw appError(ERROR_KIND.CONFLICT, 'USERNAME_TAKEN', 'Tên đăng nhập đã được dùng.');
//
// code và message vẫn đi thẳng tới client như trước: client (M07) dựa vào code để xử lý.

export const ERROR_KIND = Object.freeze({
  INVALID: 'INVALID', // dữ liệu gửi lên sai, vi phạm luật (400)
  UNAUTHENTICATED: 'UNAUTHENTICATED', // chưa đăng nhập, sai thông tin đăng nhập (401)
  FORBIDDEN: 'FORBIDDEN', // đã đăng nhập nhưng không được làm (403)
  NOT_FOUND: 'NOT_FOUND', // không có, hoặc có mà không được biết là có (404)
  CONFLICT: 'CONFLICT', // trạng thái hiện tại không cho làm (409)
  LOCKED: 'LOCKED', // tài khoản đang bị khóa (423)
  UNAVAILABLE: 'UNAVAILABLE', // dịch vụ bên ngoài (chain) đang không gọi được (503)
});

export class AppError extends Error {
  constructor(kind, code, message, extra) {
    super(message);
    this.kind = kind;
    this.code = code;
    this.extra = extra;
  }
}

export const appError = (kind, code, message, extra) => new AppError(kind, code, message, extra);
