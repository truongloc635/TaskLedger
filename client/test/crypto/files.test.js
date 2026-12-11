// Test M06 GĐ4: mã hóa file đính kèm (R08).
import { describe, test, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { base64ToBytes, randomBytes } from '../../src/crypto/encoding.js';
import { encryptFile, decryptFile, MAX_FILE_BYTES, FileTooLargeError } from '../../src/crypto/files.js';

const TEN_MEGABYTES = 10 * 1024 * 1024;
const sameBytes = (first, second) => Buffer.from(first).equals(Buffer.from(second));
const blobBytes = async blob => new Uint8Array(await blob.arrayBuffer());

describe('encryptFile / decryptFile (R08)', () => {
  test('Nghiệm thu 1: file 10 MB mã hóa rồi giải ra đúng từng byte', async () => {
    const originalBytes = randomBytes(TEN_MEGABYTES);
    const originalFile = new Blob([originalBytes], { type: 'application/pdf' });

    const startedAt = performance.now();
    const { blob, fileKeyRaw } = await encryptFile(originalFile);
    const decryptedBlob = await decryptFile(blob, fileKeyRaw, 'application/pdf');
    const elapsedMs = performance.now() - startedAt;

    expect(sameBytes(await blobBytes(decryptedBlob), originalBytes)).toBe(true);
    expect(decryptedBlob.type).toBe('application/pdf');
    // Đủ nhanh cho người dùng (thường dưới 1 giây); để rộng tay cho máy chậm.
    expect(elapsedMs).toBeLessThan(5000);
  });

  test('bản mã dài đúng bằng file gốc + 16 byte: file 10 MB vừa giới hạn 10 MB + 16 của server', async () => {
    const { blob } = await encryptFile(new Blob([randomBytes(TEN_MEGABYTES)]));
    expect(blob.size).toBe(TEN_MEGABYTES + 16);
    expect(blob.type).toBe('application/octet-stream');
  });

  test('sha256 là hash của BẢN MÃ, đúng như server tự tính bằng node:crypto', async () => {
    const { blob, sha256, fileKeyRaw } = await encryptFile(new Blob(['nội dung file thử']));
    const serverSideHash =
      '0x' +
      createHash('sha256')
        .update(await blobBytes(blob))
        .digest('hex');
    expect(sha256).toBe(serverSideHash);
    expect(base64ToBytes(fileKeyRaw)).toHaveLength(32);
  });

  test('cùng một file mã hóa hai lần ra hai khóa khác, hai bản mã khác (không lộ hai file giống nhau)', async () => {
    const sameFile = new Blob(['cùng nội dung']);
    const first = await encryptFile(sameFile);
    const second = await encryptFile(sameFile);
    expect(first.fileKeyRaw).not.toBe(second.fileKeyRaw);
    expect(first.sha256).not.toBe(second.sha256);
  });

  test('Nghiệm thu 2: sửa 1 byte file mã hóa, hoặc sai khóa file: ném lỗi', async () => {
    const { blob, fileKeyRaw } = await encryptFile(new Blob(['tài liệu mật']));
    const tamperedBytes = await blobBytes(blob);
    tamperedBytes[3] ^= 0x01;

    await expect(decryptFile(new Blob([tamperedBytes]), fileKeyRaw)).rejects.toThrow();
    const otherKey = (await encryptFile(new Blob(['khác']))).fileKeyRaw;
    await expect(decryptFile(blob, otherKey)).rejects.toThrow();
  });

  test('file quá 10 MB bị từ chối ngay trong trình duyệt', async () => {
    const oversizedFile = new Blob([new Uint8Array(MAX_FILE_BYTES + 1)]);
    await expect(encryptFile(oversizedFile)).rejects.toBeInstanceOf(FileTooLargeError);
  });
});
