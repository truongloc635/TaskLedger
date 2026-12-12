// Test câu được ký của hành động (A GĐ6). Trình duyệt và server dựng câu này độc lập; lệch một ký tự
// là chữ ký không khớp, nên câu phải ổn định tuyệt đối.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildActionStatement, signedDataHashFor, ZERO_HASH } from '../src/index.js';

const FIELDS = {
  taskId: '44444444-4444-4444-8444-444444444444',
  action: 'submit',
  actorId: '22222222-2222-4222-8222-222222222222',
  dataHash: '0x' + 'ab'.repeat(32),
  signedAt: '2026-12-12T01:02:03.456Z',
};

test('câu được ký: JSON chuẩn, có purpose cố định, khóa xếp theo thứ tự chữ cái', () => {
  assert.equal(
    buildActionStatement(FIELDS),
    '{"action":"submit","actorId":"22222222-2222-4222-8222-222222222222",' +
      `"dataHash":"0x${'ab'.repeat(32)}","purpose":"taskledger.task-action",` +
      '"signedAt":"2026-12-12T01:02:03.456Z","taskId":"44444444-4444-4444-8444-444444444444","v":1}',
  );
});

test('câu ổn định: id viết hoa, hash viết hoa, signedAt dạng Date đều ra cùng một câu', () => {
  assert.equal(
    buildActionStatement({
      ...FIELDS,
      taskId: FIELDS.taskId.toUpperCase(),
      dataHash: FIELDS.dataHash.toUpperCase().replace('0X', '0x'),
      signedAt: new Date(FIELDS.signedAt),
    }),
    buildActionStatement(FIELDS),
  );
});

test('mọi trường đều nằm trong câu: đổi người làm, hành động hay thời điểm là câu khác', () => {
  const original = buildActionStatement(FIELDS);
  assert.notEqual(buildActionStatement({ ...FIELDS, actorId: FIELDS.taskId }), original);
  assert.notEqual(buildActionStatement({ ...FIELDS, action: 'rework' }), original);
  assert.notEqual(buildActionStatement({ ...FIELDS, signedAt: '2026-12-12T01:02:03.457Z' }), original);
});

test('Hoàn thành và Hủy ký 32 byte 0 (chatDigest có sau khi ký); hành động khác ký đúng dataHash', () => {
  assert.equal(signedDataHashFor('complete', '0x' + 'cd'.repeat(32)), ZERO_HASH);
  assert.equal(signedDataHashFor('cancel', '0x' + 'cd'.repeat(32)), ZERO_HASH);
  assert.equal(signedDataHashFor('submit', FIELDS.dataHash), FIELDS.dataHash);
});
