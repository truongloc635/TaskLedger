// Kiểm thử cách tính formHash (mục 8). Không cần database: chạy được ở mọi máy.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeFormHash, computeReasonHash, computeSubmissionHash } from '../src/taskHashes.js';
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

test('reasonHash = SHA-256 của ct nối iv', async () => {
  assert.equal(await computeReasonHash({ ct: 'Y3Q=', iv: 'aXY=' }), await sha256Hex('Y3Q=aXY='));
});

test('submissionHash đúng công thức, và khác nhau khi chỉ đổi số phiên bản', async () => {
  const submission = {
    chainTaskId: 7,
    version: 1,
    encContent: { ct: 'Y3Q=', iv: 'aXY=', ephPub: { kty: 'EC' } },
    attachmentHashes: ['0x02', '0x01'],
  };
  const expectedJson =
    '{"attachments":["0x01","0x02"],"chainTaskId":7,' +
    '"encContent":{"ct":"Y3Q=","ephPub":{"kty":"EC"},"iv":"aXY="},"v":1,"version":1}';
  assert.equal(await computeSubmissionHash(submission), await sha256Hex(expectedJson));
  assert.notEqual(
    await computeSubmissionHash({ ...submission, version: 2 }),
    await computeSubmissionHash(submission),
  );
});

// Tiêu chí nghiệm thu 3 của M05: file mẫu dùng CHUNG với M06. Thư viện mật mã trình duyệt (M06) đọc
// đúng file này và phải ra đúng expectedFormHash. Server và trình duyệt cùng khớp một đáp án cố định
// thì chắc chắn khớp nhau. Nếu ai sửa công thức làm lệch hash, test này đỏ ngay.
test('formHash khớp file mẫu dùng chung với M06 (test/fixtures/formHash.json)', async () => {
  const { readFile } = await import('node:fs/promises');
  const fixture = JSON.parse(await readFile(new URL('./fixtures/formHash.json', import.meta.url), 'utf8'));
  assert.equal(await computeFormHash(fixture.input), fixture.expectedFormHash);
});
