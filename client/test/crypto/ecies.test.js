// Test M06 GĐ3: bọc khóa nhiệm vụ cho từng người, bài nộp gửi riêng Lãnh đạo (R04, R07).
import { describe, test, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { base64ToBytes, bytesToBase64 } from '../../src/crypto/encoding.js';
import { encryptText, decryptText } from '../../src/crypto/symmetric.js';
import {
  newTaskKey,
  wrapKeyFor,
  unwrapKey,
  taskKeyInfo,
  encryptForLeader,
  decryptFromStaff,
} from '../../src/crypto/ecies.js';

const subtle = globalThis.crypto.subtle;

/**
 * Người dùng giả cho test: cặp khóa ECDH sinh thẳng, KHÔNG qua PBKDF2 310000 vòng (11 người mà qua
 * generateUserKeys thì test chậm vài giây, trong khi GĐ2 đã test riêng phần đó).
 */
async function createTestUser() {
  const keyPair = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  const { kty, crv, x, y } = await subtle.exportKey('jwk', keyPair.publicKey);
  return { userId: randomUUID(), publicKeyJwk: { kty, crv, x, y }, privateKey: keyPair.privateKey };
}

/** Hai khóa AES giống nhau nếu khóa này giải được bản mã của khóa kia. */
async function expectSameKey(expectedKey, actualKey) {
  const encrypted = await encryptText(expectedKey, 'kiểm tra khóa');
  expect(await decryptText(actualKey, encrypted)).toBe('kiểm tra khóa');
}

describe('wrapKeyFor / unwrapKey (R04)', () => {
  test('Nghiệm thu 3: bọc cho 11 người (Lãnh đạo + 10 thành viên), ai cũng mở đúng bản của mình', async () => {
    const taskId = randomUUID();
    const taskKey = await newTaskKey();
    const people = await Promise.all(Array.from({ length: 11 }, createTestUser));

    const wraps = await Promise.all(
      people.map(person => wrapKeyFor(taskKey, person.publicKeyJwk, taskKeyInfo(taskId, person.userId))),
    );

    for (const [index, person] of people.entries()) {
      const unwrappedKey = await unwrapKey(
        wraps[index],
        person.privateKey,
        taskKeyInfo(taskId, person.userId),
      );
      await expectSameKey(taskKey, unwrappedKey);
      expect(unwrappedKey.extractable).toBe(false);
    }
    // Mỗi bản bọc dùng một khóa tạm riêng: 11 ephPub khác nhau.
    expect(new Set(wraps.map(wrap => wrap.ephPub.x)).size).toBe(11);
  });

  test('định dạng { ct, iv, ephPub } khớp schema server M05: ct 48 byte, iv 12 byte, ephPub JWK 4 trường', async () => {
    const person = await createTestUser();
    const wrap = await wrapKeyFor(await newTaskKey(), person.publicKeyJwk, taskKeyInfo('t', person.userId));
    expect(base64ToBytes(wrap.ct)).toHaveLength(32 + 16);
    expect(base64ToBytes(wrap.iv)).toHaveLength(12);
    expect(Object.keys(wrap.ephPub).sort()).toEqual(['crv', 'kty', 'x', 'y']);
  });

  test('Nghiệm thu 2: sai người nhận, sai info (bản bọc bị chuyển sang người hay nhiệm vụ khác), bị sửa: ném lỗi', async () => {
    const taskId = randomUUID();
    const owner = await createTestUser();
    const otherPerson = await createTestUser();
    const wrap = await wrapKeyFor(await newTaskKey(), owner.publicKeyJwk, taskKeyInfo(taskId, owner.userId));

    // Người khác dùng khóa bí mật của mình mở bản bọc của owner.
    await expect(
      unwrapKey(wrap, otherPerson.privateKey, taskKeyInfo(taskId, owner.userId)),
    ).rejects.toThrow();
    // Đúng khóa bí mật nhưng server đưa bản bọc của nhiệm vụ khác, hoặc dán nhãn người khác.
    await expect(
      unwrapKey(wrap, owner.privateKey, taskKeyInfo(randomUUID(), owner.userId)),
    ).rejects.toThrow();
    await expect(
      unwrapKey(wrap, owner.privateKey, taskKeyInfo(taskId, otherPerson.userId)),
    ).rejects.toThrow();
    // Sửa 1 byte bản mã.
    const tamperedBytes = base64ToBytes(wrap.ct);
    tamperedBytes[0] ^= 0x01;
    const tamperedWrap = { ...wrap, ct: bytesToBase64(tamperedBytes) };
    await expect(
      unwrapKey(tamperedWrap, owner.privateKey, taskKeyInfo(taskId, owner.userId)),
    ).rejects.toThrow();
  });

  test('ephPub không nằm trên đường cong P-256 bị từ chối (chống tấn công invalid curve)', async () => {
    const owner = await createTestUser();
    const wrap = await wrapKeyFor(await newTaskKey(), owner.publicKeyJwk, taskKeyInfo('t', owner.userId));
    const offCurveX = bytesToBase64(new Uint8Array(32).fill(7)).replaceAll('+', '-').replaceAll('/', '_');
    const badWrap = { ...wrap, ephPub: { ...wrap.ephPub, x: offCurveX.replace(/=+$/, '') } };
    await expect(unwrapKey(badWrap, owner.privateKey, taskKeyInfo('t', owner.userId))).rejects.toThrow();
  });
});

describe('encryptForLeader / decryptFromStaff (R07)', () => {
  const submission = {
    text: 'Đã hoàn thành báo cáo, số liệu đính kèm.',
    files: [{ name: 'bao-cao.pdf', fileKey: 'a2V5', sha256: '0x' + 'ab'.repeat(32) }],
  };

  test('Nghiệm thu 1: Lãnh đạo mở ra đúng đối tượng Nhân viên đã gửi', async () => {
    const leader = await createTestUser();
    const taskId = randomUUID();
    const encrypted = await encryptForLeader(leader.publicKeyJwk, submission, taskId);
    expect(Object.keys(encrypted).sort()).toEqual(['ct', 'ephPub', 'iv']);
    expect(await decryptFromStaff(leader.privateKey, encrypted, taskId)).toEqual(submission);
  });

  test('Nghiệm thu 2: thành viên khác (có khóa nhiệm vụ nhưng không phải Lãnh đạo) không mở được; sai taskId cũng không', async () => {
    const leader = await createTestUser();
    const colleague = await createTestUser();
    const taskId = randomUUID();
    const encrypted = await encryptForLeader(leader.publicKeyJwk, submission, taskId);

    await expect(decryptFromStaff(colleague.privateKey, encrypted, taskId)).rejects.toThrow();
    await expect(decryptFromStaff(leader.privateKey, encrypted, randomUUID())).rejects.toThrow();
  });
});
