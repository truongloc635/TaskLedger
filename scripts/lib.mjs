// Tiện ích dùng chung cho các script cài đặt. Chỉ dùng thư viện có sẵn của Node.
import { readFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const ENV_FILE = path.join(ROOT, '.env');
export const IS_WIN = process.platform === 'win32';

const color = (c, s) => (process.stdout.isTTY ? `\x1b[${c}m${s}\x1b[0m` : s);
export const ok = s => console.log(color('32', '  [OK]    ') + s);
export const warn = s => console.log(color('33', '  [CHÚ Ý] ') + s);
export const bad = s => console.log(color('31', '  [THIẾU] ') + s);
export const info = s => console.log('          ' + s);

export function parseEnv(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return out;
}

export function loadEnv() {
  if (!existsSync(ENV_FILE)) {
    console.error('Chưa có file .env. Chạy: npm run env:init');
    process.exit(1);
  }
  return parseEnv(readFileSync(ENV_FILE, 'utf8'));
}

/** Chạy lệnh, trả { ok, out }. Không dùng shell để tránh chèn lệnh. */
export function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', cwd: ROOT, ...opts });
  return {
    ok: r.status === 0,
    out: ((r.stdout || '') + (r.stderr || '')).trim(),
    status: r.status,
    error: r.error,
  };
}
