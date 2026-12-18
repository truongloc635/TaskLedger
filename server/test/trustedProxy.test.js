// GĐ4 microservice: service tin X-Forwarded-For từ máy nào (platform/trustedProxy.js).
// Chế độ đọc một lần lúc import nên chế độ private chạy trong tiến trình con có TRUSTED_PROXY=private.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isTrustedProxyIp, expressTrustProxy, trustedProxyMode } from '../src/platform/trustedProxy.js';

const IPS = [
  '127.0.0.1',
  '::ffff:127.0.0.1',
  '::1',
  '172.18.0.5',
  '::ffff:10.1.2.3',
  '192.168.1.9',
  '8.8.8.8',
  'abc',
  '',
];

test('mặc định loopback: chỉ tin gateway cùng máy, IP mạng docker và IP ngoài đều không tin', () => {
  assert.equal(trustedProxyMode, 'loopback');
  assert.deepEqual(
    IPS.map(ip => isTrustedProxyIp(ip)),
    [true, true, true, false, false, false, false, false, false],
  );
  assert.equal(isTrustedProxyIp(undefined), false);
});

test('Express chỉ tin đúng một bước (gateway), không tin IP thứ hai trong X-Forwarded-For', () => {
  assert.equal(expressTrustProxy('127.0.0.1', 0), true);
  assert.equal(expressTrustProxy('127.0.0.1', 1), false);
});

test('TRUSTED_PROXY=private (docker compose): tin thêm dải nội bộ, IP ngoài vẫn không tin', () => {
  const moduleUrl = new URL('../src/platform/trustedProxy.js', import.meta.url).href;
  const script = `const m = await import(${JSON.stringify(moduleUrl)});
    console.log(JSON.stringify([m.trustedProxyMode, ${JSON.stringify(IPS)}.map(m.isTrustedProxyIp)]));`;
  const output = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    env: { ...process.env, TRUSTED_PROXY: 'private' },
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    encoding: 'utf8',
  });
  assert.deepEqual(JSON.parse(output.trim().split('\n').at(-1)), [
    'private',
    [true, true, true, true, true, true, false, false, false],
  ]);
});
