// Lỗi HTTP dùng chung cho mọi router. Mọi lỗi trả dạng { error: { code, message } } (mục 12),
// thông báo tiếng Việt; lỗi không lường trước chỉ trả mã chung, chi tiết ghi log server (mục 10.4).
import { ZodError } from 'zod';
import { AppError, ERROR_KIND } from './errors.js';

// Loại lỗi nghiệp vụ (platform/errors.js) → mã HTTP. Chỉ lớp present cần biết bảng này.
const STATUS_OF_KIND = Object.freeze({
  [ERROR_KIND.INVALID]: 400,
  [ERROR_KIND.UNAUTHENTICATED]: 401,
  [ERROR_KIND.FORBIDDEN]: 403,
  [ERROR_KIND.NOT_FOUND]: 404,
  [ERROR_KIND.CONFLICT]: 409,
  [ERROR_KIND.LOCKED]: 423,
  [ERROR_KIND.UNAVAILABLE]: 503,
});

/** Mã HTTP của một lỗi đã biết (HttpError hoặc AppError); undefined nếu là lỗi lạ. */
export function httpStatusOf(err) {
  if (err instanceof HttpError) return err.status;
  if (err instanceof AppError) return STATUS_OF_KIND[err.kind];
  return undefined;
}

export class HttpError extends Error {
  constructor(status, code, message, extra) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export const httpError = (status, code, message, extra) => new HttpError(status, code, message, extra);

/** Bọc handler async để lỗi tự chuyển cho errorHandler (Express 4 không tự bắt Promise bị reject). */
export const asyncHandler = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// Express nhận diện middleware xử lý lỗi nhờ đủ 4 tham số, nên giữ _next dù không dùng.
export function errorHandler(err, _req, res, _next) {
  const knownStatus = httpStatusOf(err);
  if (knownStatus) {
    // Lỗi có kèm thời gian chờ (tài khoản tạm khóa): thêm header Retry-After theo chuẩn HTTP.
    if (err.extra?.retryAfterSec) res.set('Retry-After', String(err.extra.retryAfterSec));
    return res.status(knownStatus).json({ error: { code: err.code, message: err.message, ...err.extra } });
  }
  if (err instanceof ZodError) {
    return res.status(400).json({ error: { code: 'VALIDATION', message: 'Dữ liệu gửi lên không hợp lệ.' } });
  }
  // Body không phải JSON hợp lệ, hoặc quá giới hạn kích thước (lỗi của express.json)
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: { code: 'BAD_JSON', message: 'Dữ liệu gửi lên không hợp lệ.' } });
  }
  if (err.type === 'entity.too.large') {
    return res.status(413).json({ error: { code: 'TOO_LARGE', message: 'Dữ liệu gửi lên quá lớn.' } });
  }
  // Lỗi khác do request sai (charset, Content-Encoding không hỗ trợ, request bị ngắt...): lỗi phía
  // client, trả đúng mã 4xx, không in stack trace như lỗi hệ thống.
  if (err.expose && err.status >= 400 && err.status < 500) {
    return res.status(err.status).json({ error: { code: 'BAD_REQUEST', message: 'Yêu cầu không hợp lệ.' } });
  }
  console.error(err);
  res.status(500).json({ error: { code: 'INTERNAL', message: 'Lỗi hệ thống. Thử lại sau.' } });
}
