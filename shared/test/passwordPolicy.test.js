import { test } from 'node:test';
import assert from 'node:assert/strict';
import { passwordProblems, PASSWORD_RULES } from '../src/passwordPolicy.js';

test('mật khẩu đủ điều kiện: không có lỗi', () => {
  assert.deepEqual(passwordProblems('Matkhau@2026', 'an.nv'), []);
  assert.deepEqual(
    passwordProblems('Đổi mật khẩu 1 lần!', 'an.nv'),
    [],
    'chữ có dấu, dấu cách là ký tự đặc biệt',
  );
});

test('báo đúng từng lỗi', () => {
  assert.deepEqual(passwordProblems('Ab1@', ''), ['TOO_SHORT']);
  assert.deepEqual(passwordProblems('matkhau@2026'), ['NO_UPPER']);
  assert.deepEqual(passwordProblems('MATKHAU@2026'), ['NO_LOWER']);
  assert.deepEqual(passwordProblems('Matkhau@abc'), ['NO_DIGIT']);
  assert.deepEqual(passwordProblems('Matkhau2026'), ['NO_SPECIAL']);
  assert.deepEqual(passwordProblems('A' + 'a1@'.repeat(50)), ['TOO_LONG']);
  assert.deepEqual(passwordProblems(undefined), ['TOO_SHORT']);
});

test('không chứa tên đăng nhập, không phân biệt hoa thường', () => {
  assert.deepEqual(passwordProblems('X-An.Nv-2026', 'an.nv'), ['CONTAINS_USERNAME']);
});

test('độ dài đếm theo ký tự, không theo byte', () => {
  assert.deepEqual(passwordProblems('Đểđểđểđ@1A', ''), []); // 10 ký tự có dấu (nhiều hơn 10 byte)
  assert.deepEqual(passwordProblems('Đểđểđể@1A', ''), ['TOO_SHORT']); // 9 ký tự
});

test('mọi mã lỗi đều có thông báo', () => {
  const codes = new Set([...passwordProblems(''), ...passwordProblems('A'.repeat(200), 'A')]);
  for (const c of codes) assert.ok(PASSWORD_RULES[c], c);
});
