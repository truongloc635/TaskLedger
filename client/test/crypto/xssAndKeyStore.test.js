// Test M06 GĐ5: quét mẫu XSS (R09) và kho khóa trong bộ nhớ (R10).
import { describe, test, expect, beforeEach } from 'vitest';
import { scanXss } from '../../src/crypto/xss.js';
import { keyStore } from '../../src/crypto/keyStore.js';

describe('scanXss (R09)', () => {
  test.each([
    ['<script>alert(1)</script>', 'SCRIPT_TAG'],
    ['< SCRIPT src="//evil.example/x.js">', 'SCRIPT_TAG'],
    ['<img src=x onerror=alert(1)>', 'EVENT_HANDLER'],
    ['<svg/onload=fetch("//evil")>', 'EVENT_HANDLER'],
    ['<a href="#" ONCLICK = "steal()">bấm</a>', 'EVENT_HANDLER'],
    ['<a href="javascript:alert(1)">link</a>', 'JAVASCRIPT_URL'],
    ['JaVa\tScRiPt:alert(1)', 'JAVASCRIPT_URL'],
    ['＜script＞alert(1)＜/script＞', 'SCRIPT_TAG'], // ký tự toàn chiều rộng
  ])('bắt được %s', (maliciousText, expectedPattern) => {
    const scanResult = scanXss(maliciousText);
    expect(scanResult.isSuspicious).toBe(true);
    expect(scanResult.matchedPatterns).toContain(expectedPattern);
  });

  test.each([
    'Họp lúc 9h, nhớ mang báo cáo quý IV.',
    'Hệ thống online = ổn định, onboarding xong rồi.',
    'Đọc mô tả trong thư mục scripts/ nhé',
    'a < b và c > d là điều kiện',
    'Ngôn ngữ java script khác nhau',
  ])('không báo nhầm câu bình thường: %s', normalText => {
    expect(scanXss(normalText)).toEqual({ isSuspicious: false, matchedPatterns: [] });
  });

  test('chỉ trả TÊN mẫu, không trả lại nội dung (security.report không được chứa nội dung mật)', () => {
    const scanResult = scanXss('bí mật <script>x</script>');
    expect(JSON.stringify(scanResult)).not.toContain('bí mật');
  });
});

describe('keyStore (R10)', () => {
  const createAesKey = () =>
    globalThis.crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);

  beforeEach(() => keyStore.clear());

  test('lưu và lấy lại khóa bí mật, khóa nhiệm vụ theo taskId', async () => {
    const privateKey = await createAesKey(); // kho không quan tâm loại khóa, chỉ cần là CryptoKey
    const taskKey = await createAesKey();

    expect(keyStore.hasPrivateKey()).toBe(false);
    keyStore.setPrivateKey(privateKey);
    keyStore.setTaskKey('task-1', taskKey);

    expect(keyStore.getPrivateKey()).toBe(privateKey);
    expect(keyStore.getTaskKey('task-1')).toBe(taskKey);
    expect(keyStore.getTaskKey('task-khac')).toBeNull();
  });

  test('clear() khi đăng xuất bỏ hết khóa; forgetTaskKey bỏ khóa một nhiệm vụ', async () => {
    keyStore.setPrivateKey(await createAesKey());
    keyStore.setTaskKey('task-1', await createAesKey());
    keyStore.setTaskKey('task-2', await createAesKey());

    keyStore.forgetTaskKey('task-1');
    expect(keyStore.getTaskKey('task-1')).toBeNull();
    expect(keyStore.getTaskKey('task-2')).not.toBeNull();

    keyStore.clear();
    expect(keyStore.getPrivateKey()).toBeNull();
    expect(keyStore.hasPrivateKey()).toBe(false);
    expect(keyStore.getTaskKey('task-2')).toBeNull();
  });

  test('không nhận khóa dạng chuỗi hay byte (chỉ CryptoKey)', () => {
    expect(() => keyStore.setPrivateKey('bXkgcHJpdmF0ZSBrZXk=')).toThrow(TypeError);
    expect(() => keyStore.setTaskKey('task-1', new Uint8Array(32))).toThrow(TypeError);
  });

  test('GĐ11: giữ bản sao khóa ví 32 byte; clear() ghi đè số 0 và bỏ đi; sai độ dài thì từ chối', () => {
    const walletKey = new Uint8Array(32).fill(7);
    keyStore.setWalletPrivateKey(walletKey);
    walletKey.fill(0); // nơi gọi xóa mảng của mình: kho vẫn giữ bản sao riêng
    const storedKey = keyStore.getWalletPrivateKey();
    expect(storedKey[0]).toBe(7);
    keyStore.clear();
    expect(keyStore.getWalletPrivateKey()).toBeNull();
    expect(storedKey.every(byte => byte === 0)).toBe(true);
    expect(() => keyStore.setWalletPrivateKey(new Uint8Array(31))).toThrow(TypeError);
    expect(() => keyStore.setWalletPrivateKey('0x' + '11'.repeat(32))).toThrow(TypeError);
  });
});
