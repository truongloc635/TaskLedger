// npm run env:init: tạo .env từ .env.example, sinh ngẫu nhiên mật khẩu và khóa.
// Nếu .env đã có thì chỉ bổ sung biến còn thiếu, KHÔNG ghi đè giá trị cũ.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { ROOT, ENV_FILE, parseEnv, ok, info } from './lib.mjs';

const example = readFileSync(path.join(ROOT, '.env.example'), 'utf8');
const current = existsSync(ENV_FILE) ? parseEnv(readFileSync(ENV_FILE, 'utf8')) : {};
const fill = v =>
  v === '__RANDOM__'
    ? randomBytes(18).toString('base64url')
    : v === '__RANDOM_HEX_32__'
      ? randomBytes(32).toString('hex')
      : v;

let added = 0;
const lines = example.split(/\r?\n/).map(line => {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (!m) return line;
  const [, key, val] = m;
  if (key in current) return `${key}=${current[key]}`;
  added++;
  return `${key}=${fill(val)}`;
});
// Giữ lại biến người dùng tự thêm không có trong .env.example
for (const [k, v] of Object.entries(current))
  if (!new RegExp(`^${k}=`, 'm').test(example)) lines.push(`${k}=${v}`);

writeFileSync(ENV_FILE, lines.join('\n'), { mode: 0o600 });
ok(
  existsSync(ENV_FILE) && added
    ? `Đã ghi .env (thêm ${added} biến, mật khẩu và khóa sinh ngẫu nhiên)`
    : '.env đã đầy đủ, không đổi gì',
);
info('Không commit file .env. Muốn xem mật khẩu MySQL: mở file .env');
