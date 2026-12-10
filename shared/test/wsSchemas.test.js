// Test schema tin WebSocket dùng chung (M08-R04).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { clientFrameSchema, base64ByteLength, WS_MAX_CHAT_CIPHERTEXT_BYTES } from '../src/index.js';

const base64OfBytes = byteCount => randomBytes(byteCount).toString('base64');

/** Frame chat.send hợp lệ; truyền extraFields để ghi đè hoặc thêm trường. */
const buildChatSend = (extraFields = {}) => ({
  v: 1,
  type: 'chat.send',
  id: randomUUID(),
  ts: Date.now(),
  nonce: base64OfBytes(16),
  taskId: randomUUID(),
  payload: { ct: base64OfBytes(40), iv: base64OfBytes(12) },
  ...extraFields,
});

const isValid = frame => clientFrameSchema.safeParse(frame).success;

test('base64ByteLength (không dùng Buffer) đúng bằng Buffer với mọi độ dài', () => {
  for (let byteCount = 1; byteCount <= 40; byteCount++) {
    assert.equal(base64ByteLength(base64OfBytes(byteCount)), byteCount, `byteCount = ${byteCount}`);
  }
});

test('Đủ 6 loại tin client hợp lệ đều qua', () => {
  const base = { v: 1, id: randomUUID(), ts: Date.now(), nonce: base64OfBytes(16), taskId: randomUUID() };
  assert.ok(isValid({ ...base, type: 'room.join' }));
  assert.ok(isValid({ ...base, type: 'room.leave' }));
  assert.ok(isValid(buildChatSend()));
  assert.ok(isValid({ ...base, type: 'chat.history' }));
  assert.ok(isValid({ ...base, type: 'chat.history', before: randomUUID() }));
  assert.ok(isValid({ ...base, type: 'chat.typing' }));
  assert.ok(isValid({ ...base, type: 'security.report', kind: 'XSS_PATTERN', messageId: randomUUID() }));
});

test('Từ chối type không có trong danh sách (kể cả admin.broadcast) và v khác 1', () => {
  assert.ok(!isValid(buildChatSend({ type: 'admin.broadcast' })));
  assert.ok(!isValid(buildChatSend({ type: 'chat.message' }))); // loại tin chỉ server được gửi
  assert.ok(!isValid(buildChatSend({ v: 2 })));
});

test('Strict: có trường lạ là từ chối, kể cả trong payload', () => {
  assert.ok(!isValid(buildChatSend({ extra: 1 })));
  assert.ok(!isValid(buildChatSend({ senderId: randomUUID() }))); // server bỏ trường này TRƯỚC khi kiểm
  const frame = buildChatSend();
  frame.payload.html = '<b>x</b>';
  assert.ok(!isValid(frame));
});

test('taskId phải là chuỗi UUID v4: object, mảng, chuỗi chứa SQL đều bị từ chối', () => {
  for (const badTaskId of [{ $gt: '' }, [randomUUID()], "x' OR '1'='1", randomUUID().toUpperCase(), 123]) {
    assert.ok(!isValid(buildChatSend({ taskId: badTaskId })), JSON.stringify(badTaskId));
  }
});

test('Bản mã: iv đúng 12 byte, ct từ 16 byte đến 8 KB, nonce đúng 16 byte', () => {
  const withPayload = (ct, iv) => buildChatSend({ payload: { ct, iv } });
  assert.ok(isValid(withPayload(base64OfBytes(WS_MAX_CHAT_CIPHERTEXT_BYTES), base64OfBytes(12))));
  assert.ok(!isValid(withPayload(base64OfBytes(WS_MAX_CHAT_CIPHERTEXT_BYTES + 1), base64OfBytes(12))));
  assert.ok(!isValid(withPayload(base64OfBytes(15), base64OfBytes(12))));
  assert.ok(!isValid(withPayload(base64OfBytes(40), base64OfBytes(16))));
  assert.ok(!isValid(withPayload('khong phai base64!', base64OfBytes(12))));
  assert.ok(!isValid(buildChatSend({ nonce: base64OfBytes(8) })));
});

test('ts phải là số nguyên không âm', () => {
  assert.ok(!isValid(buildChatSend({ ts: '1765012345678' })));
  assert.ok(!isValid(buildChatSend({ ts: 1.5 })));
  assert.ok(!isValid(buildChatSend({ ts: -1 })));
});
