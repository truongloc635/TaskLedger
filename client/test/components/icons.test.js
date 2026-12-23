// Mọi icon giao diện dùng phải có trong font đã cắt gọn (scripts/subset-icons.py). Quên chạy lại script
// sau khi thêm icon mới thì icon hiện ô trống: test này bắt lỗi đó trước khi lên máy thật.
import { test, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ICON_CODEPOINTS from '../../src/components/iconCodepoints.json';

const sourceDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../src');

function listSourceFiles(dir) {
  return readdirSync(dir).flatMap(entry => {
    const fullPath = path.join(dir, entry);
    if (statSync(fullPath).isDirectory()) return listSourceFiles(fullPath);
    return /\.(js|jsx)$/.test(entry) ? [fullPath] : [];
  });
}

// Các chỗ đặt tên icon: <Icon name="x">, name={a ? 'x' : 'y'}, icon: 'x', icon="x", icon={a ? 'x' : 'y'}.
const ICON_PROP = /\b(?:name|icon)(?:=|:\s*)(\{[^}]*\}|"[^"]*"|'[^']*')/g;
const QUOTED_NAME = /^['"]([a-z][a-z0-9_]*)['"]$/;
// Trong {...} chỉ lấy hai kết quả của toán tử ? : (chuỗi đứng ngay sau ? hoặc :). Chuỗi đem so sánh
// như openModal === 'complete' không phải tên icon.
const TERNARY_RESULT = /[?:]\s*['"]([a-z][a-z0-9_]*)['"]/g;

test('mọi tên icon trong code đều có trong font đã cắt gọn', () => {
  const missing = new Set();
  for (const sourceFile of listSourceFiles(sourceDir)) {
    const code = readFileSync(sourceFile, 'utf8');
    // Chỉ xét file có dùng Icon (tránh bắt nhầm prop "name" của thứ khác).
    if (!/<Icon\b|icon[:=]/.test(code)) continue;
    for (const [, propValue] of code.matchAll(ICON_PROP)) {
      const iconNames = propValue.startsWith('{')
        ? [...propValue.matchAll(TERNARY_RESULT)].map(match => match[1])
        : [propValue.match(QUOTED_NAME)?.[1]].filter(Boolean);
      for (const iconName of iconNames) {
        if (!(iconName in ICON_CODEPOINTS)) missing.add(`${path.basename(sourceFile)}: ${iconName}`);
      }
    }
  }
  expect([...missing]).toEqual([]);
});
