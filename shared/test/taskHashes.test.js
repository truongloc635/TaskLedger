// Kiểm thử cách tính formHash (mục 8). Không cần database: chạy được ở mọi máy.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeFormHash } from '../src/taskHashes.js';
import { canonicalJson } from '../src/canonicalJson.js';
import { sha256Hex } from '../src/hash.js';

const WALLET_A = '0x' + 'a'.repeat(40);
const WALLET_B = '0x' + 'b'.repeat(40);
const sampleTask = {
  encTitle: { ct: 'Y3Q=', iv: 'aXY=' },
  encDescription: { ct: 'ZGVzYw==', iv: 'aXY=' },
  attachmentHashes: ['0x02', '0x01'],
  classification: 2,
  deadlineSeconds: 1_900_000_000,
  memberWallets: [WALLET_B, WALLET_A],
  submitterWallet: WALLET_A,
};

test('đúng công thức mục 8: JSON chuẩn, danh sách đã sắp xếp, deadline bằng giây', async () => {
  const expectedJson =
    '{"attachments":["0x01","0x02"],"classification":2,"deadline":1900000000,' +
    '"encDescription":{"ct":"ZGVzYw==","iv":"aXY="},"encTitle":{"ct":"Y3Q=","iv":"aXY="},' +
    `"members":["${WALLET_A}","${WALLET_B}"],"submitter":"${WALLET_A}","v":1}`;
  assert.equal(await computeFormHash(sampleTask), await sha256Hex(expectedJson));
});

test('thứ tự thành viên, thứ tự file và chữ hoa chữ thường của ví không làm đổi hash', async () => {
  const reordered = {
    ...sampleTask,
    attachmentHashes: ['0x01', '0x02'],
    memberWallets: [WALLET_A.toUpperCase().replace('0X', '0x'), WALLET_B],
    submitterWallet: WALLET_A.toUpperCase().replace('0X', '0x'),
  };
  assert.equal(await computeFormHash(reordered), await computeFormHash(sampleTask));
});

test('đổi một chi tiết (cấp mật) thì hash đổi', async () => {
  assert.notEqual(
    await computeFormHash({ ...sampleTask, classification: 3 }),
    await computeFormHash(sampleTask),
  );
});

test('không sửa mảng gốc của người gọi', async () => {
  const memberWallets = [WALLET_B, WALLET_A];
  await computeFormHash({ ...sampleTask, memberWallets });
  assert.deepEqual(memberWallets, [WALLET_B, WALLET_A]);
});

test('canonicalJson dùng chung: object khác thứ tự khóa cho cùng chuỗi', () => {
  assert.equal(canonicalJson({ ct: 1, iv: 2 }), canonicalJson({ iv: 2, ct: 1 }));
});
