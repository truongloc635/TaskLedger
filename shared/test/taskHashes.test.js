// Kiểm thử cách tính formHash (mục 8). Không cần database: chạy được ở mọi máy.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  computeFormHash,
  computeReasonHash,
  computeSubmissionHash,
  computeChatDigest,
} from '../src/taskHashes.js';
import { canonicalJson } from '../src/canonicalJson.js';
import { sha256Hex, ZERO_HASH } from '../src/hash.js';

// Id tài khoản (UUID v4): công thức v2 băm id thay cho địa chỉ ví của bản phi tập trung.
const MEMBER_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const MEMBER_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const sampleTask = {
  encTitle: { ct: 'Y3Q=', iv: 'aXY=' },
  encDescription: { ct: 'ZGVzYw==', iv: 'aXY=' },
  attachmentHashes: ['0x02', '0x01'],
  classification: 2,
  deadlineSeconds: 1_900_000_000,
  memberIds: [MEMBER_B, MEMBER_A],
  submitterId: MEMBER_A,
};

test('đúng công thức mục 8: JSON chuẩn, danh sách đã sắp xếp, deadline bằng giây', async () => {
  const expectedJson =
    '{"attachments":["0x01","0x02"],"classification":2,"deadline":1900000000,' +
    '"encDescription":{"ct":"ZGVzYw==","iv":"aXY="},"encTitle":{"ct":"Y3Q=","iv":"aXY="},' +
    `"members":["${MEMBER_A}","${MEMBER_B}"],"submitter":"${MEMBER_A}","v":2}`;
  assert.equal(await computeFormHash(sampleTask), await sha256Hex(expectedJson));
});

test('thứ tự thành viên, thứ tự file và chữ hoa chữ thường của id không làm đổi hash', async () => {
  const reordered = {
    ...sampleTask,
    attachmentHashes: ['0x01', '0x02'],
    memberIds: [MEMBER_A.toUpperCase(), MEMBER_B],
    submitterId: MEMBER_A.toUpperCase(),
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
  const memberIds = [MEMBER_B, MEMBER_A];
  await computeFormHash({ ...sampleTask, memberIds });
  assert.deepEqual(memberIds, [MEMBER_B, MEMBER_A]);
});

test('canonicalJson dùng chung: object khác thứ tự khóa cho cùng chuỗi', () => {
  assert.equal(canonicalJson({ ct: 1, iv: 2 }), canonicalJson({ iv: 2, ct: 1 }));
});

test('reasonHash = SHA-256 của ct nối iv', async () => {
  assert.equal(await computeReasonHash({ ct: 'Y3Q=', iv: 'aXY=' }), await sha256Hex('Y3Q=aXY='));
});

test('submissionHash đúng công thức, và khác nhau khi chỉ đổi số phiên bản', async () => {
  const submission = {
    taskId: MEMBER_A, // một UUID bất kỳ làm id nhiệm vụ
    version: 1,
    encContent: { ct: 'Y3Q=', iv: 'aXY=', ephPub: { kty: 'EC' } },
    attachmentHashes: ['0x02', '0x01'],
  };
  const expectedJson =
    '{"attachments":["0x01","0x02"],' +
    '"encContent":{"ct":"Y3Q=","ephPub":{"kty":"EC"},"iv":"aXY="},' +
    `"taskId":"${MEMBER_A}","v":2,"version":1}`;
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

// ---------- chatDigest (M08 GĐ7, tiêu chí nghiệm thu 4) ----------

/**
 * Cách tính ĐỘC LẬP bằng node:crypto (không dùng lại code của computeChatDigest), đúng công thức mục 8:
 * SHA-256 của chuỗi nối 32 byte SHA-256(ct + iv) của từng tin.
 */
function independentChatDigest(messages) {
  const outerHash = createHash('sha256');
  for (const { ct, iv } of messages)
    outerHash.update(
      createHash('sha256')
        .update(ct + iv, 'utf8')
        .digest(),
    );
  return '0x' + outerHash.digest('hex');
}

const sampleChat = [
  { ct: 'q0n3cGF9yDxCvfr8n0Yj3KZ0n1lqvB7x', iv: 'AAECAwQFBgcICQoL' },
  { ct: 'M2bJx0dQwq1m8m4Xc2l6uE0Z7f2Kp9tR', iv: 'DA0ODxAREhMUFRYX' },
  { ct: 'ZmFrZS1jaXBoZXJ0ZXh0LXRoaXJkLW1zZw==', iv: 'GBkaGxwdHh8gISIj' },
];

test('chatDigest khớp cách tính độc lập bằng node:crypto', async () => {
  assert.equal(await computeChatDigest(sampleChat), independentChatDigest(sampleChat));
  assert.equal(
    await computeChatDigest(sampleChat.slice(0, 1)),
    independentChatDigest(sampleChat.slice(0, 1)),
  );
});

test('chatDigest: không có tin nào thì bằng 32 byte 0', async () => {
  assert.equal(await computeChatDigest([]), ZERO_HASH);
});

test('chatDigest đổi khi sửa một byte, đổi iv hay đổi thứ tự tin', async () => {
  const original = await computeChatDigest(sampleChat);
  const editedCt = sampleChat.map((message, index) =>
    index === 1 ? { ...message, ct: message.ct.replace('M', 'N') } : message,
  );
  const editedIv = sampleChat.map((message, index) =>
    index === 2 ? { ...message, iv: 'AAAAAAAAAAAAAAAA' } : message,
  );
  const reordered = [sampleChat[1], sampleChat[0], sampleChat[2]];
  for (const changedChat of [editedCt, editedIv, reordered]) {
    assert.notEqual(await computeChatDigest(changedChat), original);
  }
});
