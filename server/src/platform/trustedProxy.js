// GĐ4 microservice: service tin X-Forwarded-For (IP thật của trình duyệt) từ những máy nào.
//
// Service đứng sau gateway, nên req.socket.remoteAddress là IP của GATEWAY. Gateway ghi IP thật của
// trình duyệt vào X-Forwarded-For. Service chỉ được tin header đó khi request đến từ gateway; nếu tin
// mọi nơi thì ai gọi thẳng vào service cũng giả được IP (lách giới hạn đăng nhập theo IP).
//
// TRUSTED_PROXY trong .env:
//   loopback (mặc định): chỉ tin 127.0.0.1 và ::1. Dùng khi chạy npm run dev:services, cả 4 tiến
//     trình trên cùng một máy.
//   private: tin thêm dải IP nội bộ 10.x, 172.16-31.x, 192.168.x. Dùng trong docker compose, vì mỗi
//     service là một container, gateway gọi sang bằng IP của mạng docker (vd 172.18.0.5), không phải
//     127.0.0.1. Mạng docker này không mở ra ngoài, cổng service không publish nên chỉ các container
//     trong compose gọi được.
//
// Deploy VPS: gateway cũng cần đúng câu hỏi này với Caddy đứng trước nó (gateway/clientIp.js), nên
// phần dựng danh sách tách thành createTrustedIpChecker(mode) để hai bên dùng chung, không viết lại.
import net from 'node:net';
import { config } from './config.js';

/** Bỏ tiền tố ::ffff: (IPv4 viết dạng IPv6). Node hay trả kiểu này khi server nghe trên cả hai. */
export function plainIpOf(ip) {
  return ip.startsWith('::ffff:') ? ip.slice('::ffff:'.length) : ip;
}

/**
 * Tạo hàm (ip) => true/false cho một chế độ: 'loopback' chỉ tin 127.x và ::1; 'private' tin thêm
 * dải nội bộ 10.x, 172.16-31.x, 192.168.x, fc00::/7 (mạng docker).
 */
export function createTrustedIpChecker(mode) {
  const trustedList = new net.BlockList();
  trustedList.addSubnet('127.0.0.0', 8, 'ipv4');
  trustedList.addAddress('::1', 'ipv6');
  if (mode === 'private') {
    trustedList.addSubnet('10.0.0.0', 8, 'ipv4');
    trustedList.addSubnet('172.16.0.0', 12, 'ipv4');
    trustedList.addSubnet('192.168.0.0', 16, 'ipv4');
    trustedList.addSubnet('fc00::', 7, 'ipv6');
  }
  return function isTrustedIp(ip) {
    if (typeof ip !== 'string' || ip === '') return false;
    const plainIp = plainIpOf(ip);
    const family = net.isIPv4(plainIp) ? 'ipv4' : net.isIPv6(plainIp) ? 'ipv6' : null;
    if (!family) return false;
    return trustedList.check(plainIp, family);
  };
}

const mode = config.trustedProxy;
export const trustedProxyMode = mode;

/** IP này có phải gateway (máy được tin X-Forwarded-For) không. */
export const isTrustedProxyIp = createTrustedIpChecker(mode);

// Hàm cho app.set('trust proxy', ...) của Express. hopIndex 0 là máy nối TCP trực tiếp tới service:
// chỉ tin đúng một bước (gateway), vì gateway ghi đè X-Forwarded-For nên header chỉ có một IP.
export const expressTrustProxy = (ip, hopIndex) => hopIndex === 0 && isTrustedProxyIp(ip);
