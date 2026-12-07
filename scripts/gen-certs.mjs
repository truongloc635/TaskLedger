// npm run certs: tạo chứng chỉ HTTPS tin cậy cho localhost bằng mkcert (cần cho cookie Secure và WSS).
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { ROOT, run, ok, bad, info } from './lib.mjs';

const dir = path.join(ROOT, 'certs');
const cert = path.join(dir, 'localhost.pem');
const key = path.join(dir, 'localhost-key.pem');
mkdirSync(dir, { recursive: true });

if (existsSync(cert) && existsSync(key) && !process.argv.includes('--force')) {
  ok('Đã có chứng chỉ trong certs/ (thêm --force để tạo lại)');
  process.exit(0);
}
const inst = run('mkcert', ['-install'], { stdio: 'inherit' });
if (!inst.ok) {
  bad('mkcert -install thất bại. Kiểm tra đã cài mkcert (npm run doctor).');
  process.exit(1);
}
const r = run('mkcert', ['-cert-file', cert, '-key-file', key, 'localhost', '127.0.0.1', '::1'], { stdio: 'inherit' });
if (!r.ok) {
  bad('Không tạo được chứng chỉ.');
  process.exit(1);
}
ok('Đã tạo certs/localhost.pem và certs/localhost-key.pem');
info('Nếu trình duyệt vẫn báo không an toàn: đóng hết cửa sổ trình duyệt rồi mở lại.');
