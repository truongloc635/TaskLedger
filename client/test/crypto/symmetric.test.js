// Test M06 GĐ1: Base64 và AES-256-GCM (R05, R06, R11). Chạy trên Node bằng Web Crypto có sẵn.
import { describe, test, expect } from 'vitest';
import { bytesToBase64, base64ToBytes, randomBytes } from '../../src/crypto/encoding.js';
import { encryptText, decryptText, chatAad, newNonce } from '../../src/crypto/symmetric.js';

// GĐ1 chưa có newTaskKey (GĐ3), nên tự sinh khóa AES-GCM 256 bit bằng Web Crypto.
const createAesKey = () =>
  globalThis.crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);

/** Đổi đúng 1 byte của chuỗi Base64 (giải ra, lật bit, mã lại) để giả lập bản mã bị sửa. */
function flipOneByte(base64Text, byteIndex = 0) {
  const byteArray = base64ToBytes(base64Text);
  byteArray[byteIndex] ^= 0x01;
  return bytesToBase64(byteArray);
}

const BASE64_STANDARD = /^[A-Za-z0-9+/]+={0,2}$/;

describe('Base64 (R11)', () => {
  test('đổi qua lại không mất byte, kể cả mảng lớn hơn một khúc 32 KB', () => {
    const original = randomBytes(100_000);
    // So bằng Buffer.equals: toEqual so từng phần tử của mảng 100 nghìn số thì rất chậm.
    expect(Buffer.from(base64ToBytes(bytesToBase64(original))).equals(Buffer.from(original))).toBe(true);
  });

  test('là Base64 chuẩn (+ /), khớp regex server M05 dùng; đúng như Buffer của Node', () => {
    const allByteValues = Uint8Array.from({ length: 256 }, (_, index) => index);
    const encoded = bytesToBase64(allByteValues);
    expect(encoded).toMatch(BASE64_STANDARD);
    expect(encoded).toBe(Buffer.from(allByteValues).toString('base64'));
  });
});

describe('encryptText / decryptText (R05)', () => {
  test('Nghiệm thu 1: văn bản tiếng Việt mã hóa rồi giải ra đúng từng ký tự', async () => {
    const taskKey = await createAesKey();
    const vietnameseText = 'Báo cáo quý IV: số liệu mật, chỉ Lãnh đạo và nhóm được xem. Ưu tiên cao! 🔒';
    const encrypted = await encryptText(taskKey, vietnameseText);

    expect(encrypted.ct).toMatch(BASE64_STANDARD);
    expect(base64ToBytes(encrypted.iv)).toHaveLength(12);
    expect(await decryptText(taskKey, encrypted)).toBe(vietnameseText);
  });

  test('mỗi lần mã hóa một IV mới: cùng văn bản ra hai bản mã khác nhau', async () => {
    const taskKey = await createAesKey();
    const first = await encryptText(taskKey, 'giống nhau');
    const second = await encryptText(taskKey, 'giống nhau');
    expect(first.iv).not.toBe(second.iv);
    expect(first.ct).not.toBe(second.ct);
  });

  test('Nghiệm thu 2: sửa 1 byte bản mã, sửa IV, hay sai khóa đều ném lỗi', async () => {
    const taskKey = await createAesKey();
    const encrypted = await encryptText(taskKey, 'nội dung mật');

    await expect(decryptText(taskKey, { ...encrypted, ct: flipOneByte(encrypted.ct) })).rejects.toThrow();
    // Byte cuối cùng nằm trong tag xác thực: sửa tag cũng phải bị phát hiện.
    const lastByteIndex = base64ToBytes(encrypted.ct).length - 1;
    await expect(
      decryptText(taskKey, { ...encrypted, ct: flipOneByte(encrypted.ct, lastByteIndex) }),
    ).rejects.toThrow();
    await expect(decryptText(taskKey, { ...encrypted, iv: flipOneByte(encrypted.iv) })).rejects.toThrow();
    await expect(decryptText(await createAesKey(), encrypted)).rejects.toThrow();
  });
});

describe('AAD của chat (R06)', () => {
  test('chatAad ghép đúng định dạng {taskId}:{senderId}:{ts}:{nonce}', () => {
    expect(chatAad('task-1', 'user-2', 1700000000000, 'bm9uY2U=')).toBe(
      'task-1:user-2:1700000000000:bm9uY2U=',
    );
  });

  test('newNonce: Base64 của 16 byte, mỗi lần một giá trị', () => {
    const nonce = newNonce();
    expect(base64ToBytes(nonce)).toHaveLength(16);
    expect(newNonce()).not.toBe(nonce);
  });

  test('Nghiệm thu 2: giải với AAD khác (mạo danh người gửi) hoặc thiếu AAD thì ném lỗi', async () => {
    const taskKey = await createAesKey();
    const nonce = newNonce();
    const realAad = chatAad('task-1', 'nguoi-gui-that', 1700000000000, nonce);
    const encrypted = await encryptText(taskKey, 'tin nhắn', realAad);

    expect(await decryptText(taskKey, encrypted, realAad)).toBe('tin nhắn');
    const forgedAad = chatAad('task-1', 'ke-mao-danh', 1700000000000, nonce);
    await expect(decryptText(taskKey, encrypted, forgedAad)).rejects.toThrow();
    await expect(decryptText(taskKey, encrypted)).rejects.toThrow();
  });
});
