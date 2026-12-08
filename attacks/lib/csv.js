// Ghi kết quả mỗi lần chạy vào attacks/results/results.csv (M10-R06).
import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../results');
export const COLUMNS = [
  'scenario',
  'mode',
  'sent',
  'accepted',
  'closedAfterMs',
  'closeCode',
  'startedAt',
  'finishedAt',
];

export function appendResult(row, file = 'results.csv') {
  mkdirSync(DIR, { recursive: true });
  const p = path.join(DIR, file);
  if (!existsSync(p)) appendFileSync(p, COLUMNS.join(',') + '\n');
  appendFileSync(p, COLUMNS.map(c => JSON.stringify(row[c] ?? '')).join(',') + '\n');
  return p;
}
