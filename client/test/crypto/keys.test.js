// Test M06 GĐ2: khóa người dùng, bọc bằng mật khẩu khóa, dấu vân tay (R01, R02, R03).
import { describe, test, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { base64ToBytes, bytesToBase64 } from '../../src/crypto/encoding.js';
import {
  generateUserKeys,
  unlockPrivateKey,
  unlockUserKeys,
  generateWalletKey,
  fingerprint,
  WrongPassphraseError,
  PBKDF2_ITERATIONS,
} from '../../src/crypto/keys.js';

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
    // GĐ11: "TLW1" 4 byte + khóa ví 32 byte + PKCS8 P-256 138 byte + tag GCM 16 byte = 190 byte,
    // vẫn nằm trong giới hạn 32..512 byte của server M02 (không phải đổi server).
    expect(base64ToBytes(encPrivateKey.ct)).toHaveLength(4 + 32 + 138 + 16);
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

describe('khóa ví trong trình duyệt (M07 GĐ11, thay MetaMask)', () => {
  test('generateUserKeys trả khóa ví 32 byte; mở lại bằng passphrase ra đúng khóa ví đó', async () => {
    expect(userKeys.walletPrivateKey).toBeInstanceOf(Uint8Array);
    expect(userKeys.walletPrivateKey).toHaveLength(32);
    const { privateKey, walletPrivateKey } = await unlockUserKeys(userKeys.encPrivateKey, PASSPHRASE);
    expect(Array.from(walletPrivateKey)).toEqual(Array.from(userKeys.walletPrivateKey));
    // Khóa ECDH đi kèm vẫn mở được và vẫn không xuất được (giữ đúng R02).
    expect(privateKey.extractable).toBe(false);
    expect(privateKey.algorithm).toMatchObject({ name: 'ECDH', namedCurve: 'P-256' });
  });

  test('sai passphrase thì không lấy được khóa ví (chống chối bỏ: chỉ chủ tài khoản ký được)', async () => {
    await expect(unlockUserKeys(userKeys.encPrivateKey, 'mat khau sai')).rejects.toBeInstanceOf(
      WrongPassphraseError,
    );
  });

  test('bản mã kiểu cũ (chỉ có PKCS8, tạo trước GĐ11) vẫn mở được, walletPrivateKey = null', async () => {
    const subtle = globalThis.crypto.subtle;
    const keyPair = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    const pkcs8 = await subtle.exportKey('pkcs8', keyPair.privateKey);
    const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
    const passphraseKey = await subtle.importKey(
      'raw',
      new TextEncoder().encode(PASSPHRASE),
      'PBKDF2',
      false,
      ['deriveKey'],
    );
    const wrappingKey = await subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
      passphraseKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt'],
    );
    const legacyEncPrivateKey = {
      ct: bytesToBase64(new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, wrappingKey, pkcs8))),
      iv: bytesToBase64(iv),
      salt: bytesToBase64(salt),
      iterations: PBKDF2_ITERATIONS,
    };
    const unlocked = await unlockUserKeys(legacyEncPrivateKey, PASSPHRASE);
    expect(unlocked.walletPrivateKey).toBeNull();
    expect(unlocked.privateKey.type).toBe('private');
  });

  test('generateWalletKey: 32 byte, khác nhau mỗi lần, khác 0', () => {
    const firstKey = generateWalletKey();
    const secondKey = generateWalletKey();
    expect(firstKey).toHaveLength(32);
    expect(Buffer.from(firstKey).equals(Buffer.from(secondKey))).toBe(false);
    expect(firstKey.some(byte => byte !== 0)).toBe(true);
  });
});
