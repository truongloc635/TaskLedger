// npm run db:shell: mở dòng lệnh MySQL bằng tài khoản ứng dụng (quyền tối thiểu).
// Thêm --root để vào bằng root.
import { loadEnv, run } from './lib.mjs';

const env = loadEnv();
const asRoot = process.argv.includes('--root');
const [user, pwd] = asRoot ? ['root', env.MYSQL_ROOT_PASSWORD] : [env.MYSQL_USER, env.MYSQL_PASSWORD];
run(
  'docker',
  [
    'exec',
    '-it',
    '-e',
    `MYSQL_PWD=${pwd}`,
    'taskledger-mysql',
    'mysql',
    `-u${user}`,
    '--default-character-set=utf8mb4',
    env.MYSQL_DATABASE,
  ],
  {
    stdio: 'inherit',
  },
);
