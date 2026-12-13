// Test câu được ký của biên nhận và mốc neo (A GĐ7). Server ký, trình duyệt dựng lại để kiểm: câu phải
// ổn định tuyệt đối, và hai loại câu không được lẫn vào nhau.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildChainAnchorStatement, buildEventReceiptStatement, serverKeyIdFor } from '../src/index.js';

const RECEIPT = {
  eventId: 7,
  taskId: '44444444-4444-4444-8444-444444444444',
  action: 'submit',
  actorId: '22222222-2222-4222-8222-222222222222',
  dataHash: '0x' + 'ab'.repeat(32),
  entryHash: '0x' + 'cd'.repeat(32),
  createdAt: '2026-12-12T01:02:03.456Z',
  keyId: '0x' + 'ef'.repeat(32),
};

test('biên nhận: bỏ trường signature và trường lạ, viết hoa hay Date vẫn ra cùng câu', () => {
  const statement = buildEventReceiptStatement(RECEIPT);
  assert.equal(buildEventReceiptStatement({ ...RECEIPT, signature: 'x', extra: 1 }), statement);
  assert.equal(
    buildEventReceiptStatement({
      ...RECEIPT,
      eventId: '7',
      taskId: RECEIPT.taskId.toUpperCase(),
      createdAt: new Date(RECEIPT.createdAt),
    }),
    statement,
  );
  assert.match(statement, /"purpose":"taskledger.event-receipt"/);
});

test('biên nhận: mọi trường đều nằm trong câu', () => {
  const statement = buildEventReceiptStatement(RECEIPT);
  for (const [field, otherValue] of [
    ['eventId', 8],
    ['action', 'rework'],
    ['entryHash', '0x' + '00'.repeat(32)],
    ['keyId', '0x' + '11'.repeat(32)],
  ]) {
    assert.notEqual(buildEventReceiptStatement({ ...RECEIPT, [field]: otherValue }), statement, field);
  }
});

test('mốc neo có purpose riêng: chữ ký biên nhận không dùng làm chữ ký mốc neo được', () => {
  const anchorStatement = buildChainAnchorStatement({
    lastEventId: 7,
    lastEntryHash: RECEIPT.entryHash,
    eventCount: 7,
    issuedAt: RECEIPT.createdAt,
    keyId: RECEIPT.keyId,
  });
  assert.match(anchorStatement, /"purpose":"taskledger.chain-anchor"/);
  assert.notEqual(anchorStatement, buildEventReceiptStatement(RECEIPT));
});

test('mã khóa server chỉ phụ thuộc bốn trường của khóa công khai', async () => {
  const publicKey = { crv: 'P-256', kty: 'EC', x: 'a'.repeat(43), y: 'b'.repeat(43) };
  const keyId = await serverKeyIdFor(publicKey);
  assert.match(keyId, /^0x[0-9a-f]{64}$/);
  assert.equal(await serverKeyIdFor({ ...publicKey, ext: true, key_ops: ['verify'] }), keyId);
  assert.notEqual(await serverKeyIdFor({ ...publicKey, x: 'c'.repeat(43) }), keyId);
});
