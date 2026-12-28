// Kiểm thử gói bản sao IPFS (A GĐ1 bản sao): dựng một chuỗi gói đúng, rồi thử từng kiểu gian lận mà
// follower phải bắt được.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ZERO_HASH,
  computeTaskEventHash,
  serverKeyIdFor,
  computeReplicaContentHash,
  buildReplicaStatement,
  verifyReplicaBundle,
  verifyReplicaContinuation,
  isReplicaSignedBy,
  replicaHeaderOf,
  REPLICA_BUNDLE_KIND,
} from '../src/index.js';

const TASK_ID = '11111111-1111-4111-8111-111111111111';
const ACTOR_ID = '22222222-2222-4222-8222-222222222222';

/** n dòng nhật ký nối tiếp nhau, bắt đầu từ id startId, móc vào prevHash. */
async function makeEvents(startId, count, prevHash, digit = null) {
  const events = [];
  for (let index = 0; index < count; index++) {
    const event = {
      id: startId + index * 2, // id nhảy cóc như khi MySQL bỏ số: vẫn phải hợp lệ
      taskId: TASK_ID,
      action: index === 0 ? 'create' : 'accept',
      actorId: ACTOR_ID,
      dataHash: '0x' + String(digit ?? index % 10).repeat(64),
      signature: null,
      signedAt: null,
      prevHash,
      createdAt: new Date(Date.UTC(2026, 11, 28, 1, 0, index)).toISOString(),
    };
    event.entryHash = await computeTaskEventHash(event);
    prevHash = event.entryHash;
    events.push(event);
  }
  return events;
}

const keyPair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
  'sign',
  'verify',
]);
const publicKeyJwk = await crypto.subtle.exportKey('jwk', keyPair.publicKey);
const keyId = await serverKeyIdFor(publicKeyJwk);

/** Dựng và ký một gói giống cách replicaService trên server làm. */
async function makeBundle({ seq, prevCid, prevEntryHash, events, eventCount }) {
  const tasks = [{ task: { id: TASK_ID, enc_title: { ct: 'AAA', iv: 'BBB' } }, members: [] }];
  const header = {
    kind: REPLICA_BUNDLE_KIND,
    v: 1,
    seq,
    prevCid,
    fromEventId: events[0].id,
    lastEventId: events.at(-1).id,
    eventCount,
    prevEntryHash,
    lastEntryHash: events.at(-1).entryHash,
    createdAt: '2026-12-28T02:00:00.000Z',
    keyId,
    contentHash: await computeReplicaContentHash({ events, tasks }),
  };
  const signatureBytes = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    keyPair.privateKey,
    new TextEncoder().encode(buildReplicaStatement(header)),
  );
  const signature = Buffer.from(signatureBytes).toString('base64');
  return { ...header, signature, events, tasks };
}

const firstEvents = await makeEvents(1, 3, ZERO_HASH);
const first = await makeBundle({
  seq: 1,
  prevCid: null,
  prevEntryHash: ZERO_HASH,
  events: firstEvents,
  eventCount: 3,
});
const firstHeld = { ...replicaHeaderOf(first), cid: 'bafy-goi-1' };
const secondEvents = await makeEvents(7, 2, first.lastEntryHash);
const second = await makeBundle({
  seq: 2,
  prevCid: 'bafy-goi-1',
  prevEntryHash: first.lastEntryHash,
  events: secondEvents,
  eventCount: 5,
});

const clone = value => structuredClone(value);

test('chuỗi gói đúng: từng gói hợp lệ, gói 1 móc vào đầu chuỗi, gói 2 nối tiếp gói 1', async () => {
  assert.deepEqual(await verifyReplicaBundle(first), { ok: true });
  assert.deepEqual(await verifyReplicaBundle(second), { ok: true });
  assert.deepEqual(verifyReplicaContinuation(null, first), { ok: true });
  assert.deepEqual(verifyReplicaContinuation(firstHeld, second), { ok: true });
  assert.equal(await isReplicaSignedBy(first, publicKeyJwk), true);
  assert.equal(await isReplicaSignedBy(second, publicKeyJwk), true);
});

test('sửa nội dung một dòng nhật ký trong gói: entry_hash không khớp', async () => {
  const tampered = clone(second);
  tampered.events[1].actorId = '33333333-3333-4333-8333-333333333333';
  assert.equal((await verifyReplicaBundle(tampered)).reason, 'EVENT_TAMPERED');
});

test('sửa dòng rồi tính lại hash: chuỗi trong gói vẫn liền nhưng contentHash và chữ ký lộ ra', async () => {
  const tampered = clone(second);
  tampered.events[1].dataHash = '0x' + 'f'.repeat(64);
  tampered.events[1].entryHash = await computeTaskEventHash(tampered.events[1]);
  tampered.lastEntryHash = tampered.events[1].entryHash;
  assert.equal((await verifyReplicaBundle(tampered)).reason, 'CONTENT_TAMPERED');
  // Tính lại luôn contentHash thì gói tự nó hợp lệ, nhưng không có khóa server để ký lại
  tampered.contentHash = await computeReplicaContentHash(tampered);
  assert.deepEqual(await verifyReplicaBundle(tampered), { ok: true });
  assert.equal(await isReplicaSignedBy(tampered, publicKeyJwk), false);
});

test('xóa một dòng ở giữa gói: dòng sau không móc vào dòng trước', async () => {
  const tampered = clone(first);
  tampered.events.splice(1, 1);
  assert.equal((await verifyReplicaBundle(tampered)).reason, 'CHAIN_BROKEN');
});

test('sửa ảnh chụp nhiệm vụ (bản mã) mà giữ nguyên nhật ký: contentHash không khớp', async () => {
  const tampered = clone(first);
  tampered.tasks[0].task.enc_title.ct = 'ZZZ';
  assert.equal((await verifyReplicaBundle(tampered)).reason, 'CONTENT_TAMPERED');
});

test('viết lại lịch sử rồi đóng gói lại (rẽ nhánh): follower từ chối', async () => {
  // Kẻ nắm server dựng lại cả chuỗi từ đầu với nội dung khác, ký bằng chính khóa server: gói mới tự nó
  // hợp lệ, chữ ký đúng, nhưng không móc vào dòng cuối follower đã nhận.
  const rewrittenEvents = await makeEvents(1, 5, ZERO_HASH, 7); // nội dung khác bản gốc
  const forged = await makeBundle({
    seq: 2,
    prevCid: 'bafy-goi-1',
    prevEntryHash: rewrittenEvents[2].entryHash,
    events: rewrittenEvents.slice(3),
    eventCount: 5,
  });
  forged.events[0].prevHash = rewrittenEvents[2].entryHash;
  assert.deepEqual(await verifyReplicaBundle(forged), { ok: true });
  assert.equal(await isReplicaSignedBy(forged, publicKeyJwk), true);
  assert.equal(verifyReplicaContinuation(firstHeld, forged).reason, 'FORK');
  // Trỏ sang gói 1 khác (CID khác) cũng là rẽ nhánh
  assert.equal(verifyReplicaContinuation({ ...firstHeld, cid: 'bafy-khac' }, second).reason, 'FORK');
});

test('bỏ qua một gói, gói đầu không phải số 1, lặp lại dòng cũ', async () => {
  assert.equal(verifyReplicaContinuation(firstHeld, { ...second, seq: 3 }).reason, 'BAD_SEQ');
  assert.equal(verifyReplicaContinuation(null, second).reason, 'NOT_FIRST');
  const repeated = { ...second, fromEventId: firstHeld.lastEventId };
  assert.equal(verifyReplicaContinuation(firstHeld, repeated).reason, 'BAD_RANGE');
});

test('chữ ký: khóa khác, keyId khác, chữ ký hỏng đều bị từ chối', async () => {
  const otherKeys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  const otherJwk = await crypto.subtle.exportKey('jwk', otherKeys.publicKey);
  assert.equal(await isReplicaSignedBy(first, otherJwk), false);
  assert.equal(await isReplicaSignedBy({ ...first, signature: 'khong-phai-base64!' }, publicKeyJwk), false);
  assert.equal(await isReplicaSignedBy({ ...first, seq: 9 }, publicKeyJwk), false);
});

test('sai định dạng và đầu gói không khớp nội dung', async () => {
  assert.equal((await verifyReplicaBundle({ kind: 'khac' })).reason, 'BAD_FORMAT');
  assert.equal((await verifyReplicaBundle({ ...first, events: [] })).reason, 'BAD_FORMAT');
  assert.equal((await verifyReplicaBundle({ ...first, lastEventId: 99 })).reason, 'BAD_RANGE');
  assert.equal((await verifyReplicaBundle({ ...first, lastEntryHash: ZERO_HASH })).reason, 'CHAIN_BROKEN');
});
