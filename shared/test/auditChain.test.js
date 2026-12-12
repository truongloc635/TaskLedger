// Test chuỗi hash của nhật ký (A GĐ5). Mỗi test giả một kiểu tấn công của người có quyền root MySQL
// và kiểm verifyTaskEventChain chỉ ra đúng dòng bị động vào.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GENESIS_PREV_HASH, computeTaskEventHash, verifyTaskEventChain, ZERO_HASH } from '../src/index.js';

const TASK_ID = '44444444-4444-4444-8444-444444444444';
const LEADER_ID = '11111111-1111-4111-8111-111111111111';
const STAFF_ID = '22222222-2222-4222-8222-222222222222';

/** Dựng một chuỗi hợp lệ giống hệt cách server ghi (insertTaskEvent). */
async function buildChain(actions) {
  const events = [];
  let prevHash = GENESIS_PREV_HASH;
  for (const [index, [action, actorId]] of actions.entries()) {
    const event = {
      id: index + 1,
      taskId: TASK_ID,
      action,
      actorId,
      dataHash:
        '0x' +
        String(index + 1)
          .repeat(64)
          .slice(0, 64),
      prevHash,
      createdAt: new Date(Date.UTC(2026, 11, 12, 1, 0, index, 123)),
    };
    event.entryHash = await computeTaskEventHash(event);
    events.push(event);
    prevHash = event.entryHash;
  }
  return events;
}

const LIFECYCLE = [
  ['create', LEADER_ID],
  ['accept', STAFF_ID],
  ['submit', STAFF_ID],
  ['complete', LEADER_ID],
];
const headOf = events => ({ lastEventId: events.at(-1).id, lastEntryHash: events.at(-1).entryHash });

test('chuỗi nguyên vẹn: ok, headHash là entry_hash dòng cuối', async () => {
  const events = await buildChain(LIFECYCLE);
  const result = await verifyTaskEventChain(events, headOf(events));
  assert.equal(result.ok, true);
  assert.equal(result.checkedCount, 4);
  assert.equal(result.headHash, events.at(-1).entryHash);
});

test('bảng trống: ok, đầu chuỗi là 32 byte 0', async () => {
  const result = await verifyTaskEventChain([], { lastEventId: 0, lastEntryHash: ZERO_HASH });
  assert.equal(result.ok, true);
});

test('hash ổn định: cùng dữ liệu cho cùng hash dù createdAt là Date hay chuỗi ISO, id viết hoa hay thường', async () => {
  const fields = {
    prevHash: GENESIS_PREV_HASH,
    taskId: TASK_ID,
    action: 'accept',
    actorId: STAFF_ID,
    dataHash: ZERO_HASH,
    createdAt: new Date('2026-12-12T01:02:03.456Z'),
  };
  const fromDate = await computeTaskEventHash(fields);
  const fromString = await computeTaskEventHash({
    ...fields,
    taskId: TASK_ID.toUpperCase(),
    createdAt: '2026-12-12T01:02:03.456Z',
  });
  assert.equal(fromDate, fromString);
  assert.match(fromDate, /^0x[0-9a-f]{64}$/);
});

test('root sửa nội dung một dòng ở giữa (đổi người làm): chỉ ra đúng dòng đó', async () => {
  const events = await buildChain(LIFECYCLE);
  events[1] = { ...events[1], actorId: LEADER_ID }; // giả như Lãnh đạo tự nhận việc
  const result = await verifyTaskEventChain(events, headOf(events));
  assert.equal(result.ok, false);
  assert.equal(result.brokenAt.id, 2);
  assert.match(result.brokenAt.reason, /bị sửa/);
});

test('root sửa nội dung VÀ tính lại entry_hash của dòng đó: dòng sau bị đứt', async () => {
  const events = await buildChain(LIFECYCLE);
  const tampered = { ...events[2], dataHash: '0x' + 'f'.repeat(64) };
  tampered.entryHash = await computeTaskEventHash(tampered);
  events[2] = tampered;
  const result = await verifyTaskEventChain(events, headOf(events));
  assert.equal(result.ok, false);
  assert.equal(result.brokenAt.id, 4); // prev_hash của dòng 4 vẫn trỏ vào hash CŨ của dòng 3
  assert.match(result.brokenAt.reason, /prev_hash/);
});

test('root xóa một dòng ở giữa: dòng ngay sau bị đứt', async () => {
  const events = await buildChain(LIFECYCLE);
  events.splice(2, 1); // xóa dòng "submit"
  const result = await verifyTaskEventChain(events, headOf(events));
  assert.equal(result.ok, false);
  assert.equal(result.brokenAt.id, 4);
});

test('root xóa dòng CUỐI: không còn dòng sau, nhưng đầu chuỗi tố cáo', async () => {
  const events = await buildChain(LIFECYCLE);
  const realHead = headOf(events);
  events.pop(); // xóa dòng "complete"
  assert.equal((await verifyTaskEventChain(events)).ok, true); // không có đầu chuỗi thì không thấy
  const result = await verifyTaskEventChain(events, realHead);
  assert.equal(result.ok, false);
  assert.equal(result.brokenAt.id, null);
  assert.match(result.brokenAt.reason, /đầu chuỗi/);
});

test('root chèn một dòng giả vào giữa: bị phát hiện', async () => {
  const events = await buildChain(LIFECYCLE);
  const fake = { ...events[1], id: 99, action: 'feedback', prevHash: events[1].entryHash };
  fake.entryHash = await computeTaskEventHash(fake);
  events.splice(2, 0, fake);
  const result = await verifyTaskEventChain(events, headOf(events));
  assert.equal(result.ok, false);
  assert.equal(result.brokenAt.id, 3); // dòng sau dòng giả vẫn trỏ vào dòng thật trước đó
});

// ---------- A GĐ6: chữ ký nằm trong entry_hash ----------

test('dòng có chữ ký dùng công thức v2: root tráo hay xóa chữ ký trong dòng là đứt chuỗi', async () => {
  const signedEvent = {
    id: 1,
    taskId: TASK_ID,
    action: 'accept',
    actorId: STAFF_ID,
    dataHash: ZERO_HASH,
    prevHash: GENESIS_PREV_HASH,
    createdAt: new Date('2026-12-12T01:00:00.000Z'),
    signature: 'A'.repeat(86) + '==',
    signedAt: new Date('2026-12-12T00:59:59.500Z'),
  };
  signedEvent.entryHash = await computeTaskEventHash(signedEvent);
  // Cùng nội dung nhưng không có chữ ký thì ra hash khác (v1): không thể "bỏ chữ ký" mà giữ hash.
  assert.notEqual(signedEvent.entryHash, await computeTaskEventHash({ ...signedEvent, signature: null }));

  const head = { lastEventId: 1, lastEntryHash: signedEvent.entryHash };
  assert.equal((await verifyTaskEventChain([signedEvent], head)).ok, true);
  const swapped = { ...signedEvent, signature: 'B'.repeat(86) + '==' };
  assert.equal((await verifyTaskEventChain([swapped], head)).brokenAt.id, 1);
  const removed = { ...signedEvent, signature: null, signedAt: null };
  assert.equal((await verifyTaskEventChain([removed], head)).ok, false);
});
