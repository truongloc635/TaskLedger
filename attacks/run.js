// npm run attack -- <mã kịch bản>   ví dụ: npm run attack -- A4
import { existsSync } from 'node:fs';
import { assertLocalTarget } from './lib/guard.js';

const CODES = ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'D1', 'D2', 'D3', 'D4', 'D5'];
const code = (process.argv[2] || '').toUpperCase();
const TARGET = assertLocalTarget(process.env.ATTACK_TARGET || 'https://localhost:8443');

if (!CODES.includes(code)) {
  console.log('Cách dùng: npm run attack -- <mã>   Mã: ' + CODES.join(', '));
  process.exit(1);
}
const file = new URL(`./scenarios/${code}.js`, import.meta.url);
if (!existsSync(file)) {
  console.log(`Kịch bản ${code} chưa viết (gói M10).`);
  process.exit(1);
}
// Chứng chỉ mkcert không nằm trong kho CA của Node: chỉ bỏ kiểm tra vì đích đã chắc chắn là localhost.
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
const { default: scenario } = await import(file);
await scenario({ target: TARGET });
