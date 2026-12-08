// npm run db:password: đặt mật khẩu thật (từ .env) cho tài khoản MySQL của ứng dụng.
// database/02_app_user.sql tạo tài khoản với mật khẩu mẫu; script này thay bằng mật khẩu ngẫu nhiên trong .env.
import { loadEnv, run, ok, bad, info } from './lib.mjs';

const env = loadEnv();
const SAFE = /^[A-Za-z0-9_\-@.]{12,64}$/;
if (!SAFE.test(env.MYSQL_PASSWORD || '')) {
  bad('MYSQL_PASSWORD trong .env phải dài 12 đến 64 ký tự, chỉ gồm chữ, số và _ - @ .');
  process.exit(1);
}
const sql = `ALTER USER '${env.MYSQL_USER || 'taskledger_app'}'@'%' IDENTIFIED BY '${env.MYSQL_PASSWORD}'; FLUSH PRIVILEGES;`;
const r = run('docker', [
  'exec',
  '-e',
  `MYSQL_PWD=${env.MYSQL_ROOT_PASSWORD}`,
  'taskledger-mysql',
  'mysql',
  '-uroot',
  '-e',
  sql,
]);
if (!r.ok) {
  bad('Không đặt được mật khẩu: ' + r.out);
  info('MySQL chưa chạy? Chạy: npm run db:up');
  info('Nếu tự cài MySQL (không dùng Docker), đăng nhập root và chạy câu lệnh sau:');
  info(`ALTER USER 'taskledger_app'@'%' IDENTIFIED BY '<MYSQL_PASSWORD trong .env>';`);
  process.exit(1);
}
ok('Đã đặt mật khẩu cho tài khoản taskledger_app theo .env');
