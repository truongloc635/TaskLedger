// npm run db:shell: mở dòng lệnh MySQL bằng tài khoản của một service (quyền tối thiểu).
//   npm run db:shell              identity_app, schema taskledger_identity
//   npm run db:shell -- --task    task_app, schema taskledger_task
//   npm run db:shell -- --root    root
import { loadEnv, run } from './lib.mjs';

const env = loadEnv();
const args = process.argv.slice(2);
let account;
if (args.includes('--root')) account = { user: 'root', password: env.MYSQL_ROOT_PASSWORD, database: '' };
else if (args.includes('--task')) {
  account = {
    user: env.MYSQL_TASK_USER || 'task_app',
    password: env.MYSQL_TASK_PASSWORD,
    database: env.MYSQL_TASK_DATABASE || 'taskledger_task',
  };
} else {
  account = {
    user: env.MYSQL_IDENTITY_USER || 'identity_app',
    password: env.MYSQL_IDENTITY_PASSWORD,
    database: env.MYSQL_IDENTITY_DATABASE || 'taskledger_identity',
  };
}
run(
  'docker',
  [
    'exec',
    '-it',
    '-e',
    `MYSQL_PWD=${account.password}`,
    env.MYSQL_CONTAINER || 'taskledger-mysql',
    'mysql',
    `-u${account.user}`,
    '--default-character-set=utf8mb4',
    ...(account.database ? [account.database] : []),
  ],
  { stdio: 'inherit' },
);
