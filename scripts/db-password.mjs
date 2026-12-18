// npm run db:password: đặt mật khẩu thật (từ .env) cho các tài khoản MySQL của ứng dụng.
// GĐ2c: mỗi service một tài khoản (database/08_split_schemas.sql tạo với mật khẩu mẫu):
//   identity_app <- MYSQL_IDENTITY_PASSWORD     task_app <- MYSQL_TASK_PASSWORD
import { loadEnv, run, ok, bad, info } from './lib.mjs';

const env = loadEnv();
const SAFE = /^[A-Za-z0-9_\-@.]{12,64}$/;
const container = env.MYSQL_CONTAINER || 'taskledger-mysql';
const accounts = [
  { user: env.MYSQL_IDENTITY_USER || 'identity_app', passwordName: 'MYSQL_IDENTITY_PASSWORD' },
  { user: env.MYSQL_TASK_USER || 'task_app', passwordName: 'MYSQL_TASK_PASSWORD' },
];

for (const { passwordName } of accounts) {
  if (!SAFE.test(env[passwordName] || '')) {
    bad(
      `${passwordName} trong .env phải dài 12 đến 64 ký tự, chỉ gồm chữ, số và _ - @ . (chạy: npm run env:init)`,
    );
    process.exit(1);
  }
}
const sql =
  accounts
    .map(({ user, passwordName }) => `ALTER USER '${user}'@'%' IDENTIFIED BY '${env[passwordName]}';`)
    .join(' ') + ' FLUSH PRIVILEGES;';
const r = run('docker', [
  'exec',
  '-e',
  `MYSQL_PWD=${env.MYSQL_ROOT_PASSWORD}`,
  container,
  'mysql',
  '-uroot',
  '-e',
  sql,
]);
if (!r.ok) {
  bad('Không đặt được mật khẩu: ' + r.out);
  info('MySQL chưa chạy? Chạy: npm run db:up');
  info('Nếu tự cài MySQL (không dùng Docker), đăng nhập root và chạy:');
  for (const { user, passwordName } of accounts)
    info(`ALTER USER '${user}'@'%' IDENTIFIED BY '<${passwordName} trong .env>';`);
  process.exit(1);
}
ok(`Đã đặt mật khẩu cho ${accounts.map(account => account.user).join(', ')} theo .env`);
