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

// M01-R05: sha256Hex (Web Crypto) phải cho cùng kết quả với node:crypto, và trình duyệt cũng vậy.
// Trang kiểm tra cài đặt (client/src/App.jsx) dùng đúng vector SAMPLE dưới đây để kiểm tra trên trình duyệt.
test('khớp với node:crypto cho chuỗi, tiếng Việt và dữ liệu nhị phân ngẫu nhiên', async () => {
  const { createHash, randomBytes } = await import('node:crypto');
  const ref = data => '0x' + createHash('sha256').update(data).digest('hex');
  for (const s of ['', 'abc', 'Tuyệt mật', '😀'.repeat(100)])
    assert.equal(await sha256Hex(s), ref(Buffer.from(s, 'utf8')));
  for (let i = 0; i < 20; i++) {
    const bytes = new Uint8Array(randomBytes(i * 97));
    assert.equal(await sha256Hex(bytes), ref(bytes));
  }
});
test('vector dùng chung với trình duyệt: canonicalJson tiếng Việt', async () => {
  const { canonicalJson } = await import('../src/canonicalJson.js');
  const sample = { title: 'Nhiệm vụ Tuyệt mật', b: [2, 1], a: null };
  assert.equal(
    await sha256Hex(canonicalJson(sample)),
    '0xc1b000305ae607ab3c5df357438d27a8f7aad65448c6df26204b4ed3404be8d7',
  );
});
