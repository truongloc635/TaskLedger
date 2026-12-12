// Test kho biên nhận và việc ghi nhớ khóa server (A GĐ7, tasks/receipts.js).
import { describe, test, expect, vi, beforeEach } from 'vitest';
import { serverKeyIdFor } from '@taskledger/shared';

const apiGet = vi.fn();
vi.mock('../../src/api/client.js', () => ({ api: { get: (...args) => apiGet(...args) } }));
const { saveReceipt, listReceipts, listReceiptsForTask, loadServerKey } =
  await import('../../src/tasks/receipts.js');

// Môi trường test là node: tự dựng localStorage tối giản.
const storage = new Map();
globalThis.localStorage = {
  getItem: key => (storage.has(key) ? storage.get(key) : null),
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: key => storage.delete(key),
};
beforeEach(() => storage.clear());

const USER_ID = 'u1';
const receiptFor = (eventId, taskId = 't1') => ({
  eventId,
  taskId,
  entryHash: '0x' + '0'.repeat(64),
  signature: 'sig',
});
const keyA = { crv: 'P-256', kty: 'EC', x: 'a'.repeat(43), y: 'b'.repeat(43) };
const keyB = { crv: 'P-256', kty: 'EC', x: 'c'.repeat(43), y: 'd'.repeat(43) };

describe('kho biên nhận', () => {
  test('cất theo tài khoản, lọc theo nhiệm vụ, không trùng dòng nhật ký', () => {
    saveReceipt(USER_ID, receiptFor(1));
    saveReceipt(USER_ID, receiptFor(1)); // cùng dòng: thay, không thêm
    saveReceipt(USER_ID, receiptFor(2, 't2'));
    saveReceipt('u2', receiptFor(3));
    expect(listReceipts(USER_ID)).toHaveLength(2);
    expect(listReceiptsForTask(USER_ID, 't1').map(receipt => receipt.eventId)).toEqual([1]);
    expect(listReceipts('u2')).toHaveLength(1);
  });

  test('bỏ qua thứ không phải biên nhận; dữ liệu hỏng trong localStorage thì coi như rỗng', () => {
    saveReceipt(USER_ID, undefined);
    saveReceipt(USER_ID, { eventId: 5 });
    expect(listReceipts(USER_ID)).toEqual([]);
    storage.set(`taskledger.receipts.${USER_ID}`, '{hong');
    expect(listReceipts(USER_ID)).toEqual([]);
  });
});

describe('ghi nhớ khóa server (tin ở lần đầu)', () => {
  test('lần đầu ghi nhớ; lần sau cùng khóa là same; khóa khác là changed và KHÔNG ghi đè khóa cũ', async () => {
    apiGet.mockResolvedValueOnce({ data: { publicKey: keyA, keyId: 'server-tu-khai' } });
    const first = await loadServerKey();
    expect(first.pinStatus).toBe('new');
    expect(first.keyId).toBe(await serverKeyIdFor(keyA)); // tự tính, không tin keyId server gửi

    apiGet.mockResolvedValueOnce({ data: { publicKey: keyA } });
    expect((await loadServerKey()).pinStatus).toBe('same');

    apiGet.mockResolvedValueOnce({ data: { publicKey: keyB } });
    const changed = await loadServerKey();
    expect(changed.pinStatus).toBe('changed');
    expect(changed.pinnedKey.keyId).toBe(await serverKeyIdFor(keyA));
  });
});
