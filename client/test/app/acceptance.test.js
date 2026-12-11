// Nghiệm thu M07 kiểm được bằng mã nguồn:
//   2. dangerouslySetInnerHTML chỉ có trong VulnerableMessage (xem test/chat/chat.test.js)
//   3. không lưu khóa vào bộ nhớ trình duyệt: không đoạn mã nào trong client/src đụng tới các kho lưu
//      bền (localStorage, sessionStorage, IndexedDB, Cache API) hay tự ghi cookie. Khóa chỉ nằm trong
//      biến của keyStore (M06), mất khi tải lại trang.
import { describe, test, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const sourceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../src');

function listSourceFiles(directory) {
  return readdirSync(directory).flatMap(entry => {
    const fullPath = path.join(directory, entry);
    if (statSync(fullPath).isDirectory()) return listSourceFiles(fullPath);
    return /\.(jsx?|tsx?)$/.test(entry) ? [fullPath] : [];
  });
}

/** Bỏ comment để câu giải thích trong comment không làm test báo nhầm. */
const stripComments = sourceText =>
  sourceText.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

const PERSISTENT_STORAGE_PATTERNS = [
  /localStorage/,
  /sessionStorage/,
  /indexedDB/i,
  /\bcaches\./,
  /document\.cookie\s*=/, // đọc cookie csrf thì được, GHI cookie thì không
];

describe('Nghiệm thu 3: không có khóa trong bộ nhớ lưu bền của trình duyệt', () => {
  test.each(PERSISTENT_STORAGE_PATTERNS.map(pattern => [String(pattern), pattern]))(
    'không file nào trong client/src dùng %s',
    (_name, pattern) => {
      const offendingFiles = listSourceFiles(sourceRoot)
        .filter(filePath => pattern.test(stripComments(readFileSync(filePath, 'utf8'))))
        .map(filePath => path.relative(sourceRoot, filePath));
      expect(offendingFiles).toEqual([]);
    },
  );

  test('đăng xuất hay hết phiên đều xóa khóa khỏi bộ nhớ (session.jsx gọi keyStore.clear)', () => {
    const sessionSource = readFileSync(path.join(sourceRoot, 'session.jsx'), 'utf8');
    expect(sessionSource).toMatch(/keyStore\.clear\(\)/);
  });
});
