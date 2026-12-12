// Kiểm thử kho khóa trên thiết bị (A GĐ9): bản bọc khóa bí mật chỉ nằm trên máy đã tạo khóa.
// Mỗi "thiết bị" là một kho localStorage giả riêng (Node không có localStorage).
import { describe, test, expect } from 'vitest';
import { generateUserKeys, unlockUserKeys } from '../../src/crypto/index.js';
import {
  saveDeviceKeys,
  loadDeviceKeys,
  forgetDeviceKeys,
  deviceKeyStatus,
  isSamePublicKey,
} from '../../src/deviceKeys.js';

const PASSPHRASE = 'mat khau khoa thu nghiem';
const USER_ID = '11111111-1111-4111-8111-111111111111';

/** Một thiết bị: kho chuỗi trong bộ nhớ, cùng ba hàm như localStorage. */
function newDevice() {
  const items = new Map();
  return {
    items,
    getItem: key => (items.has(key) ? items.get(key) : null),
    setItem: (key, value) => items.set(key, String(value)),
    removeItem: key => items.delete(key),
  };
}

// Sinh khóa một lần cho cả file: PBKDF2 310000 vòng tốn vài trăm mili giây mỗi lần.
const userKeys = await generateUserKeys(PASSPHRASE);
/** Đúng những gì server trả ở GET /me/keys từ GĐ9: chỉ hai khóa công khai. */
const serverKeys = { publicKey: userKeys.publicKeyJwk, signingPublicKey: userKeys.signingPublicKeyJwk };

describe('A GĐ9: khóa chỉ dùng được trên thiết bị đã tạo', () => {
  test('máy đã tạo khóa: có bản bọc đúng khóa, nhập mật khẩu khóa là mở được', async () => {
    const firstDevice = newDevice();
    saveDeviceKeys(USER_ID, userKeys, firstDevice);
    const deviceKeys = loadDeviceKeys(USER_ID, firstDevice);
    expect(deviceKeyStatus(deviceKeys, serverKeys)).toBe('ready');
    const { privateKey, signingKey } = await unlockUserKeys(deviceKeys.encPrivateKey, PASSPHRASE);
    expect(privateKey.extractable).toBe(false);
    expect(signingKey).not.toBeNull();
  });

  test('máy mới: biết đủ mật khẩu cũng không có gì để mở (server không còn giữ bản bọc)', () => {
    const newMachine = newDevice();
    expect(loadDeviceKeys(USER_ID, newMachine)).toBeNull();
    expect(deviceKeyStatus(loadDeviceKeys(USER_ID, newMachine), serverKeys)).toBe('missing');
    // Thứ duy nhất máy mới lấy được từ server là khóa công khai: không có trường nào là khóa bí mật.
    expect(Object.keys(serverKeys).sort()).toEqual(['publicKey', 'signingPublicKey']);
    expect(JSON.stringify(serverKeys)).not.toContain('"d"');
  });

  test('chỉ bản bọc được cất, không phải khóa đã mở: đọc trộm kho vẫn phải đoán mật khẩu khóa', async () => {
    const device = newDevice();
    saveDeviceKeys(USER_ID, userKeys, device);
    const storedText = [...device.items.values()].join('');
    expect(storedText).toContain(userKeys.encPrivateKey.ct);
    await expect(
      unlockUserKeys(loadDeviceKeys(USER_ID, device).encPrivateKey, 'doan sai mat khau'),
    ).rejects.toMatchObject({ name: 'WrongPassphrase' });
  });

  test('khóa đã được cấp lại ở nơi khác: bản bọc trên máy cũ bị coi là cũ', async () => {
    const oldDevice = newDevice();
    saveDeviceKeys(USER_ID, userKeys, oldDevice);
    const newKeys = await generateUserKeys(PASSPHRASE);
    const newServerKeys = { publicKey: newKeys.publicKeyJwk, signingPublicKey: newKeys.signingPublicKeyJwk };
    expect(deviceKeyStatus(loadDeviceKeys(USER_ID, oldDevice), newServerKeys)).toBe('outdated');
  });

  test('mỗi tài khoản một ngăn; quên bản bọc thì máy thành máy mới', () => {
    const device = newDevice();
    saveDeviceKeys(USER_ID, userKeys, device);
    expect(loadDeviceKeys('22222222-2222-4222-8222-222222222222', device)).toBeNull();
    forgetDeviceKeys(USER_ID, device);
    expect(loadDeviceKeys(USER_ID, device)).toBeNull();
  });

  test('dữ liệu hỏng coi như không có; trình duyệt không cho lưu thì báo lỗi ngay', () => {
    const device = newDevice();
    device.setItem(`taskledger.deviceKeys.${USER_ID}`, '{hong');
    expect(loadDeviceKeys(USER_ID, device)).toBeNull();
    const refusingDevice = { ...newDevice(), setItem: () => {} }; // nhận lệnh mà không ghi gì
    expect(() => saveDeviceKeys(USER_ID, userKeys, refusingDevice)).toThrow();
  });

  test('so khóa công khai theo tọa độ điểm, không theo thứ tự trường', () => {
    const { kty, crv, x, y } = userKeys.publicKeyJwk;
    expect(isSamePublicKey({ y, x, crv, kty }, userKeys.publicKeyJwk)).toBe(true);
    expect(isSamePublicKey(userKeys.publicKeyJwk, userKeys.signingPublicKeyJwk)).toBe(false);
    expect(isSamePublicKey(null, userKeys.publicKeyJwk)).toBe(false);
  });
});
