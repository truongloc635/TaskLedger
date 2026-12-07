import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sha256Hex, ZERO_HASH } from '../src/hash.js';

test('SHA-256 của chuỗi rỗng đúng vector chuẩn', async () => {
  assert.equal(await sha256Hex(''), '0xe3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
});
test('SHA-256 của "abc" đúng vector chuẩn', async () => {
  assert.equal(await sha256Hex('abc'), '0xba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});
test('chuỗi và Uint8Array cho cùng kết quả', async () => {
  assert.equal(await sha256Hex('Mật'), await sha256Hex(new TextEncoder().encode('Mật')));
});
test('ZERO_HASH dài 66 ký tự', () => {
  assert.equal(ZERO_HASH.length, 66);
});
