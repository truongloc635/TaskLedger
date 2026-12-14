// Test pipeline xử lý frame WebSocket (M08-R03). Không cần MySQL hay kết nối thật: gọi thẳng các lớp.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import {
  runPipeline,
  messagePipeline,
  validateFrameSchema,
  ok,
  reject,
  CLOSE_CODE,
} from '../src/task/present/ws/pipeline.js';

const ctx = { connId: randomUUID(), userId: randomUUID(), role: 'STAFF', ip: '127.0.0.1' };

const buildChatSend = (extraFields = {}) => ({
  v: 1,
  type: 'chat.send',
  id: randomUUID(),
  ts: Date.now(),
  nonce: randomBytes(16).toString('base64'),
  taskId: randomUUID(),
  payload: { ct: randomBytes(40).toString('base64'), iv: randomBytes(12).toString('base64') },
  ...extraFields,
});

/** Tạo frame như lúc vừa nhận từ thư viện ws: Buffer dữ liệu thô và cờ nhị phân. */
const rawFrame = (content, isBinary = false) => ({
  rawData: Buffer.from(typeof content === 'string' ? content : JSON.stringify(content)),
  isBinary,
});

test('Frame hợp lệ qua hết pipeline, frame.message là dữ liệu đã kiểm', async () => {
  const sentFrame = buildChatSend();
  const frame = rawFrame(sentFrame);
  assert.deepEqual(await runPipeline(ctx, frame), ok());
  assert.deepEqual(frame.message, sentFrame);
});

test('Từ chối: frame nhị phân, JSON hỏng, JSON không phải object, sai schema', async () => {
  assert.equal((await runPipeline(ctx, rawFrame(buildChatSend(), true))).code, 'BINARY_FRAME');
  assert.equal((await runPipeline(ctx, rawFrame('{"v":1,'))).code, 'BAD_JSON');
  for (const notObject of ['[1,2]', '"chuoi"', '42', 'null']) {
    assert.equal((await runPipeline(ctx, rawFrame(notObject))).code, 'BAD_JSON', notObject);
  }
  assert.equal(
    (await runPipeline(ctx, rawFrame(buildChatSend({ type: 'admin.broadcast' })))).code,
    'INVALID_FRAME',
  );
});

test('Frame quá 16 KB bị từ chối và yêu cầu đóng kết nối mã 1009', async () => {
  const result = await runPipeline(ctx, rawFrame('x'.repeat(16 * 1024 + 1)));
  assert.equal(result.code, 'FRAME_TOO_LARGE');
  assert.equal(result.closeCode, CLOSE_CODE.MESSAGE_TOO_BIG);
});

test('Lỗi tiếng Việt chung chung, không lộ chi tiết của zod', async () => {
  const result = await runPipeline(ctx, rawFrame(buildChatSend({ taskId: 'abc' })));
  assert.equal(result.message, 'Tin nhắn sai định dạng.');
});

test('Trường danh tính client tự khai bị bỏ đi, không làm hỏng frame (tiêu chí 3)', async () => {
  const frame = rawFrame(buildChatSend({ senderId: randomUUID(), role: 'ADMIN', from: 'x', admin: true }));
  assert.deepEqual(await runPipeline(ctx, frame), ok());
  for (const identityField of ['senderId', 'role', 'from', 'admin']) {
    assert.equal(identityField in frame.message, false, identityField);
  }
});

test('M09 chèn được lớp mới vào giữa mà không sửa handler: lớp từ chối thì dừng ngay', async () => {
  const visitedLayers = [];
  const rejectSpoofFields = (_ctx, frame) => {
    visitedLayers.push('spoof');
    return 'senderId' in frame.json ? reject('SPOOF_FIELD', 'Không được tự khai danh tính.') : ok();
  };
  const trackingValidate = (layerCtx, frame) => {
    visitedLayers.push('schema');
    return validateFrameSchema(layerCtx, frame);
  };
  const layers = messagePipeline.map(layer => (layer === validateFrameSchema ? trackingValidate : layer));
  layers.splice(layers.indexOf(trackingValidate), 0, rejectSpoofFields);

  const result = await runPipeline(ctx, rawFrame(buildChatSend({ senderId: randomUUID() })), layers);

  assert.equal(result.code, 'SPOOF_FIELD');
  assert.deepEqual(visitedLayers, ['spoof']); // không tới bước kiểm schema
});
