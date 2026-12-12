// Nghiệm thu M07 kiểm được bằng mã nguồn:
//   2. dangerouslySetInnerHTML chỉ có trong VulnerableMessage (xem test/chat/chat.test.js)
//   3. không lưu khóa vào bộ nhớ trình duyệt: không đoạn mã nào trong client/src đụng tới các kho lưu
//      bền (localStorage, sessionStorage, IndexedDB, Cache API) hay tự ghi cookie. Khóa chỉ nằm trong
//      biến của keyStore (M06), mất khi tải lại trang.
//      Ngoại lệ duy nhất (A GĐ7): tasks/receipts.js cất BIÊN NHẬN và KHÓA CÔNG KHAI của server vào
//      localStorage. Cả hai không có gì bí mật, và phải sống qua lần tải lại trang mới có tác dụng
//      (biên nhận là bằng chứng để so về sau). Test bên dưới chặn file đó đụng tới khóa của người dùng.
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

/** Chỉ file này được dùng localStorage, và chỉ cho biên nhận cùng khóa công khai của server. */
const RECEIPT_STORE_FILE = path.join(sourceRoot, 'tasks', 'receipts.js');

describe('Nghiệm thu 3: không có khóa trong bộ nhớ lưu bền của trình duyệt', () => {
  test.each(PERSISTENT_STORAGE_PATTERNS.map(pattern => [String(pattern), pattern]))(
    'không file nào trong client/src dùng %s (trừ kho biên nhận)',
    (_name, pattern) => {
      const offendingFiles = listSourceFiles(sourceRoot)
        .filter(filePath => filePath !== RECEIPT_STORE_FILE)
        .filter(filePath => pattern.test(stripComments(readFileSync(filePath, 'utf8'))))
        .map(filePath => path.relative(sourceRoot, filePath));
      expect(offendingFiles).toEqual([]);
    },
  );

  test('kho biên nhận không đụng tới khóa người dùng, và chỉ dùng localStorage', () => {
    const receiptStoreSource = stripComments(readFileSync(RECEIPT_STORE_FILE, 'utf8'));
    expect(receiptStoreSource).not.toMatch(/keyStore|crypto\/|privateKey|signingKey|taskKey|passphrase/i);
    expect(receiptStoreSource).not.toMatch(/sessionStorage|indexedDB|\bcaches\.|document\.cookie/i);
  });

  test('đăng xuất hay hết phiên đều xóa khóa khỏi bộ nhớ (session.jsx gọi keyStore.clear)', () => {
    const sessionSource = readFileSync(path.join(sourceRoot, 'session.jsx'), 'utf8');
    expect(sessionSource).toMatch(/keyStore\.clear\(\)/);
  });
});
