// Gọi API NỘI BỘ giữa các service (GĐ2 microservice).
//
// Khi chạy tách (TASKLEDGER_MODE=services), identity, task, ledger là ba tiến trình. Chúng hỏi nhau qua
// các đường dẫn /internal/... bằng HTTP thường trên 127.0.0.1 (không qua gateway, trình duyệt không
// gọi được). Hai lớp chặn:
//   1. Service chỉ nghe trên SERVICE_HOST (mặc định 127.0.0.1): máy khác trong mạng không tới được.
//   2. Mỗi lời gọi kèm header X-Internal-Token = INTERNAL_SERVICE_TOKEN (.env). Tiến trình lạ trên cùng
//      máy không biết khóa thì bị 403. So bằng timingSafeEqual để không lộ khóa qua thời gian so.
//
// Lỗi của service kia được CHUYỂN NGUYÊN về: identity trả 401 UNAUTHENTICATED thì bên gọi cũng ném
// 401 UNAUTHENTICATED, client không thấy khác gì lúc còn chạy chung một tiến trình.
import { timingSafeEqual } from 'node:crypto';
import { config } from './config.js';
import { httpError } from './http.js';

export const INTERNAL_TOKEN_HEADER = 'x-internal-token';
const CALL_TIMEOUT_MS = 10_000;

function isSameToken(received, expected) {
  if (typeof received !== 'string' || !received || !expected) return false;
  const [receivedBytes, expectedBytes] = [Buffer.from(received), Buffer.from(expected)];
  return receivedBytes.length === expectedBytes.length && timingSafeEqual(receivedBytes, expectedBytes);
}

/** Middleware cho router /internal: chỉ nhận lời gọi có đúng khóa nội bộ. */
export function requireInternalToken(req, _res, next) {
  if (!isSameToken(req.get(INTERNAL_TOKEN_HEADER), config.internalToken)) {
    return next(httpError(403, 'INTERNAL_ONLY', 'Chỉ dành cho service nội bộ.'));
  }
  next();
}

/**
 * Client gọi một service khác.
 * @param {string} serviceName  tên để ghi vào thông báo lỗi ("identity", "task")
 * @param {string} baseUrl      ví dụ http://127.0.0.1:8601
 */
export function makeInternalClient(serviceName, baseUrl) {
  /**
   * @param {'GET'|'POST'} method
   * @param {string} path  bắt đầu bằng /internal/
   * @param {object} [body]
   * @returns {Promise<any>} trường `result` trong JSON trả về (quy ước: mọi API nội bộ trả { result })
   */
  async function call(method, path, body) {
    let response;
    try {
      response = await fetch(baseUrl + path, {
        method,
        headers: {
          [INTERNAL_TOKEN_HEADER]: config.internalToken,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
      });
    } catch (error) {
      console.error(`[internal] Không gọi được ${serviceName}-service ${method} ${path}:`, error.message);
      throw httpError(503, 'SERVICE_UNAVAILABLE', 'Hệ thống đang bận, vui lòng thử lại sau.');
    }
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      const { code = 'INTERNAL', message = 'Lỗi hệ thống. Thử lại sau.', ...extra } = payload?.error ?? {};
      throw httpError(response.status, code, message, Object.keys(extra).length ? extra : undefined);
    }
    return payload?.result;
  }

  return {
    get: path => call('GET', path),
    post: (path, body = {}) => call('POST', path, body),
  };
}
