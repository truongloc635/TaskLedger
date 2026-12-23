// Deploy VPS: gateway lấy IP thật của trình duyệt khi có Caddy đứng trước (gateway/clientIp.js).
// Test hàm makeClientIpOf với từng chế độ, không cần chạy gateway hay đổi biến môi trường.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeClientIpOf, clientIpOf } from '../src/gateway/clientIp.js';
import { createTrustedIpChecker } from '../src/platform/trustedProxy.js';

/** Request giả: chỉ cần IP kết nối và header. */
function fakeRequest(socketIp, forwardedFor) {
  const headers = forwardedFor === undefined ? {} : { 'x-forwarded-for': forwardedFor };
  return { socket: { remoteAddress: socketIp }, headers };
}

test('mặc định (none, chạy ở máy): bỏ qua X-Forwarded-For, kẻ gian không giả được IP', () => {
  // Biến GATEWAY_TRUSTED_PROXY không đặt khi chạy test nên clientIpOf là bản mặc định.
  assert.equal(clientIpOf(fakeRequest('203.0.113.7', '1.2.3.4')), '203.0.113.7');
  assert.equal(clientIpOf(fakeRequest('127.0.0.1', '1.2.3.4')), '127.0.0.1');
});

test('có Caddy trong mạng docker (private): lấy IP CUỐI do Caddy ghi, bỏ phần trình duyệt tự gửi', () => {
  const clientIpOfBehindCaddy = makeClientIpOf(createTrustedIpChecker('private'));
  // Trình duyệt tự gửi "9.9.9.9" để giả IP, Caddy nối IP thật 198.51.100.20 vào cuối.
  assert.equal(clientIpOfBehindCaddy(fakeRequest('172.18.0.9', '9.9.9.9, 198.51.100.20')), '198.51.100.20');
  assert.equal(clientIpOfBehindCaddy(fakeRequest('::ffff:172.18.0.9', '198.51.100.20')), '198.51.100.20');
  assert.equal(clientIpOfBehindCaddy(fakeRequest('172.18.0.9', '::ffff:198.51.100.20')), '198.51.100.20');
});

test('kết nối KHÔNG phải từ proxy được tin: không đọc header dù chế độ private', () => {
  const clientIpOfBehindCaddy = makeClientIpOf(createTrustedIpChecker('private'));
  assert.equal(clientIpOfBehindCaddy(fakeRequest('203.0.113.7', '1.2.3.4')), '203.0.113.7');
});

test('header thiếu, rỗng hay rác thì dùng IP kết nối', () => {
  const clientIpOfBehindCaddy = makeClientIpOf(createTrustedIpChecker('loopback'));
  assert.equal(clientIpOfBehindCaddy(fakeRequest('127.0.0.1')), '127.0.0.1');
  assert.equal(clientIpOfBehindCaddy(fakeRequest('127.0.0.1', '')), '127.0.0.1');
  assert.equal(clientIpOfBehindCaddy(fakeRequest('127.0.0.1', '1.2.3.4, khong-phai-ip')), '127.0.0.1');
  assert.equal(clientIpOfBehindCaddy(fakeRequest('127.0.0.1', '198.51.100.20')), '198.51.100.20');
});
