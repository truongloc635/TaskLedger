// Test M06 GĐ2: khóa người dùng, bọc bằng mật khẩu khóa, dấu vân tay (R01, R02, R03).
import { describe, test, expect } from 'vitest';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { buildActionStatement, ZERO_HASH } from '@taskledger/shared';
import { base64ToBytes, bytesToBase64 } from '../../src/crypto/encoding.js';
import {
  generateUserKeys,
  unlockPrivateKey,
  unlockUserKeys,
  fingerprint,
  WrongPassphraseError,
  PBKDF2_ITERATIONS,
} from '../../src/crypto/keys.js';
import { signTaskAction } from '../../src/crypto/signing.js';

const PASSPHRASE = 'Mật khẩu khóa của tôi 2026!';

// PBKDF2 310000 vòng mất vài trăm ms mỗi lần: sinh một lần, các test dùng chung.
const userKeys = await generateUserKeys(PASSPHRASE);

describe('generateUserKeys (R01)', () => {
  test('trả đúng định dạng: JWK P-256 bốn trường, encPrivateKey Base64 với salt 16 byte, 310000 vòng', () => {
    expect(Object.keys(userKeys.publicKeyJwk).sort()).toEqual(['crv', 'kty', 'x', 'y']);
    expect(userKeys.publicKeyJwk).toMatchObject({ kty: 'EC', crv: 'P-256' });
    expect(userKeys.publicKeyJwk.x).toHaveLength(43); // 32 byte base64url, khớp schema server M02

    const { encPrivateKey } = userKeys;
    expect(base64ToBytes(encPrivateKey.salt)).toHaveLength(16);
    expect(base64ToBytes(encPrivateKey.iv)).toHaveLength(12);
    expect(encPrivateKey.iterations).toBe(PBKDF2_ITERATIONS);
    expect(PBKDF2_ITERATIONS).toBe(310_000);
    // A GĐ6: "TLS1" 4 byte + độ dài 2 byte + PKCS8 ECDH 138 byte + PKCS8 ECDSA 138 byte + tag GCM
    // 16 byte = 298 byte, vẫn nằm trong giới hạn 32..512 byte của server M02.
    expect(base64ToBytes(encPrivateKey.ct)).toHaveLength(4 + 2 + 138 + 138 + 16);
  });

  test('hai lần sinh (kể cả cùng mật khẩu) ra khóa khác, salt khác', async () => {
    const otherKeys = await generateUserKeys(PASSPHRASE);
    expect(otherKeys.publicKeyJwk.x).not.toBe(userKeys.publicKeyJwk.x);
    expect(otherKeys.encPrivateKey.salt).not.toBe(userKeys.encPrivateKey.salt);
  });
});

describe('unlockPrivateKey (R02)', () => {
  test('đúng mật khẩu: trả CryptoKey ECDH bí mật, KHÔNG xuất được', async () => {
    const privateKey = await unlockPrivateKey(userKeys.encPrivateKey, PASSPHRASE);
    expect(privateKey.type).toBe('private');
    expect(privateKey.algorithm).toMatchObject({ name: 'ECDH', namedCurve: 'P-256' });
    expect(privateKey.extractable).toBe(false);
    // Script nào (kể cả XSS) cố xuất khóa ra cũng bị Web Crypto từ chối.
    await expect(globalThis.crypto.subtle.exportKey('pkcs8', privateKey)).rejects.toThrow();
  });

  test('Nghiệm thu 2: sai mật khẩu khóa thì ném WrongPassphrase', async () => {
    const unlockAttempt = unlockPrivateKey(userKeys.encPrivateKey, 'mat khau sai');
    await expect(unlockAttempt).rejects.toBeInstanceOf(WrongPassphraseError);
    await expect(unlockPrivateKey(userKeys.encPrivateKey, 'mat khau sai')).rejects.toMatchObject({
      name: 'WrongPassphrase',
    });
  });

  test('encPrivateKey bị sửa 1 byte (server gian) cũng ném WrongPassphrase, không ra khóa rác', async () => {
    const tamperedBytes = base64ToBytes(userKeys.encPrivateKey.ct);
    tamperedBytes[10] ^= 0x01;
    const tampered = { ...userKeys.encPrivateKey, ct: bytesToBase64(tamperedBytes) };
    await expect(unlockPrivateKey(tampered, PASSPHRASE)).rejects.toBeInstanceOf(WrongPassphraseError);
  });
});

describe('fingerprint (R03)', () => {
  test('16 byte đầu của SHA-256(khóa raw), hex in hoa, 8 nhóm 4 ký tự', async () => {
    const keyFingerprint = await fingerprint(userKeys.publicKeyJwk);
    expect(keyFingerprint).toMatch(/^([0-9A-F]{4} ){7}[0-9A-F]{4}$/);

    // Tính lại bằng node:crypto (một cài đặt độc lập) để chắc đúng công thức: raw = 0x04 || x || y.
    const rawPublicKey = Buffer.concat([
      Buffer.from([0x04]),
      Buffer.from(userKeys.publicKeyJwk.x, 'base64url'),
      Buffer.from(userKeys.publicKeyJwk.y, 'base64url'),
    ]);
    const expectedHex = createHash('sha256').update(rawPublicKey).digest('hex').slice(0, 32).toUpperCase();
    expect(keyFingerprint.replaceAll(' ', '')).toBe(expectedHex);
  });

  test('JWK có thêm ext, key_ops (như Web Crypto xuất ra) vẫn cho cùng dấu vân tay', async () => {
    const jwkWithExtras = { ...userKeys.publicKeyJwk, ext: true, key_ops: [] };
    expect(await fingerprint(jwkWithExtras)).toBe(await fingerprint(userKeys.publicKeyJwk));
  });
});

/** Bọc một bản rõ tùy ý bằng passphrase, y như generateUserKeys: để giả bản mã kiểu cũ. */
async function wrapPlainBytes(plainBytes) {
  const subtle = globalThis.crypto.subtle;
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const passphraseKey = await subtle.importKey('raw', new TextEncoder().encode(PASSPHRASE), 'PBKDF2', false, [
    'deriveKey',
  ]);
  const wrappingKey = await subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
    passphraseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt'],
  );
  return {
    ct: bytesToBase64(
      new Uint8Array(
        await globalThis.crypto.subtle.encrypt({ name: 'AES-GCM', iv }, wrappingKey, plainBytes),
      ),
    ),
    iv: bytesToBase64(iv),
    salt: bytesToBase64(salt),
    iterations: PBKDF2_ITERATIONS,
  };
}

async function newEcdhPkcs8() {
  const subtle = globalThis.crypto.subtle;
  const keyPair = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  return new Uint8Array(await subtle.exportKey('pkcs8', keyPair.privateKey));
}

describe('khóa ký ECDSA P-256 (A GĐ6, thay khóa ví)', () => {
  test('generateUserKeys trả khóa ký công khai riêng, khác khóa mã hóa; bản mã vừa giới hạn 512 byte', () => {
    expect(Object.keys(userKeys.signingPublicKeyJwk).sort()).toEqual(['crv', 'kty', 'x', 'y']);
    expect(userKeys.signingPublicKeyJwk.x).not.toBe(userKeys.publicKeyJwk.x);
    expect(base64ToBytes(userKeys.encPrivateKey.ct).length).toBeLessThanOrEqual(512);
  });

  test('mở bằng passphrase: cả hai khóa là CryptoKey KHÔNG xuất được', async () => {
    const { privateKey, signingKey } = await unlockUserKeys(userKeys.encPrivateKey, PASSPHRASE);
    expect(privateKey.extractable).toBe(false);
    expect(signingKey.extractable).toBe(false);
    expect(signingKey.algorithm).toMatchObject({ name: 'ECDSA', namedCurve: 'P-256' });
    expect(signingKey.usages).toEqual(['sign']);
    await expect(globalThis.crypto.subtle.exportKey('pkcs8', signingKey)).rejects.toThrow();
  });

  test('chữ ký Web Crypto được Node kiểm đúng như server làm; đổi dataHash là không khớp', async () => {
    const { signingKey } = await unlockUserKeys(userKeys.encPrivateKey, PASSPHRASE);
    const fields = {
      taskId: '44444444-4444-4444-8444-444444444444',
      action: 'accept',
      actorId: '22222222-2222-4222-8222-222222222222',
      dataHash: ZERO_HASH,
    };
    const signature = await signTaskAction(signingKey, fields);
    expect(signature.signedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(base64ToBytes(signature.value)).toHaveLength(64);

    // Đúng cách server kiểm (server/src/tasks/actionSignature.js).
    const serverVerify = dataHash =>
      verify(
        'sha256',
        Buffer.from(buildActionStatement({ ...fields, dataHash, signedAt: signature.signedAt }), 'utf8'),
        {
          key: createPublicKey({ key: userKeys.signingPublicKeyJwk, format: 'jwk' }),
          dsaEncoding: 'ieee-p1363',
        },
        Buffer.from(signature.value, 'base64'),
      );
    expect(serverVerify(ZERO_HASH)).toBe(true);
    expect(serverVerify('0x' + '1'.repeat(64))).toBe(false);
  });

  test('sai passphrase thì không mở được khóa ký (chỉ chủ tài khoản ký được)', async () => {
    await expect(unlockUserKeys(userKeys.encPrivateKey, 'mat khau sai')).rejects.toBeInstanceOf(
      WrongPassphraseError,
    );
  });

  test('bản mã kiểu cũ vẫn mở được khóa mã hóa, signingKey = null', async () => {
    // Trước M07 GĐ11: chỉ có PKCS8.
    const plainOnly = await unlockUserKeys(await wrapPlainBytes(await newEcdhPkcs8()), PASSPHRASE);
    expect(plainOnly.signingKey).toBeNull();
    expect(plainOnly.privateKey.type).toBe('private');

    // M07 GĐ11 đến A GĐ5: "TLW1" || khóa ví 32 byte || PKCS8. Khóa ví bị bỏ qua.
    const ecdhPkcs8 = await newEcdhPkcs8();
    const walletFormat = new Uint8Array(4 + 32 + ecdhPkcs8.length);
    walletFormat.set([0x54, 0x4c, 0x57, 0x31], 0);
    walletFormat.set(new Uint8Array(32).fill(7), 4);
    walletFormat.set(ecdhPkcs8, 36);
    const walletUnlocked = await unlockUserKeys(await wrapPlainBytes(walletFormat), PASSPHRASE);
    expect(walletUnlocked.signingKey).toBeNull();
    expect(walletUnlocked.privateKey.algorithm).toMatchObject({ name: 'ECDH' });
  });
});
