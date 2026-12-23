// Deploy VPS: gateway xác định IP THẬT của trình duyệt để ghi vào X-Forwarded-For gửi cho service.
//
// Chạy ở máy: trình duyệt nối thẳng vào gateway, IP của kết nối TCP chính là IP trình duyệt.
// Lên VPS: Caddy đứng trước gateway để lo chứng chỉ HTTPS thật (Let's Encrypt). Khi đó kết nối TCP tới
// gateway là của CADDY, nếu vẫn lấy IP kết nối thì MỌI người dùng có chung một IP (IP của Caddy):
//   - khóa đăng nhập theo IP (M02) chặn cả lớp chỉ vì một người gõ sai nhiều lần;
//   - access log, cảnh báo IP lạ ghi sai hết.
// Caddy ghi IP trình duyệt vào X-Forwarded-For, nên gateway đọc header đó, nhưng CHỈ khi kết nối đến từ
// proxy được tin (GATEWAY_TRUSTED_PROXY). Không tin bừa: ai nối thẳng vào gateway cũng tự đặt được header
// này để giả IP, né khóa đăng nhập.
//
// Lấy IP CUỐI CÙNG trong header, không lấy IP đầu: header dạng "ip1, ip2, ip3", mỗi proxy NỐI THÊM IP
// mình thấy vào cuối. Phần đầu là thứ trình duyệt tự gửi lên (giả được). IP cuối do Caddy (proxy ta tin)
// tự ghi, nên đó là IP thật của máy nối tới Caddy.
import net from 'node:net';
import { config } from '../platform/config.js';
import { createTrustedIpChecker, plainIpOf } from '../platform/trustedProxy.js';

/**
 * Tạo hàm clientIpOf(req) với một hàm kiểm proxy cho trước. Tách ra để test được cả hai chế độ mà
 * không phải đổi biến môi trường.
 */
export function makeClientIpOf(isTrustedUpstream) {
  return function clientIpOf(req) {
    const socketIp = req.socket.remoteAddress;
    if (!isTrustedUpstream(socketIp)) return socketIp;
    const header = req.headers['x-forwarded-for'];
    if (typeof header !== 'string' || header.trim() === '') return socketIp;
    const lastHop = plainIpOf(header.split(',').at(-1).trim());
    // Header rác (không phải IP) thì coi như không có, dùng IP kết nối cho an toàn.
    return net.isIP(lastHop) ? lastHop : socketIp;
  };
}

// 'none' (mặc định, chạy ở máy): không tin ai, giữ nguyên hành vi cũ.
const isTrustedUpstream =
  config.gatewayTrustedProxy === 'none' ? () => false : createTrustedIpChecker(config.gatewayTrustedProxy);

export const clientIpOf = makeClientIpOf(isTrustedUpstream);
