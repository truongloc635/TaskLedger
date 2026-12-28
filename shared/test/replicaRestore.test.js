// Kiểm thử phần thuần của công cụ khôi phục (A GĐ3 bản sao): kiểm cả chuỗi gói, gộp gói.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ZERO_HASH,
  computeTaskEventHash,
  serverKeyIdFor,
  computeReplicaContentHash,
  buildReplicaStatement,
  verifyReplicaSequence,
  mergeReplicaBundles,
  REPLICA_BUNDLE_KIND,
} from '../src/index.js';

const TASK_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TASK_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ACTOR_ID = '22222222-2222-4222-8222-222222222222';

const serverKeys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
  'sign',
  'verify',
]);
const serverJwk = await crypto.subtle.exportKey('jwk', serverKeys.publicKey);
const keyId = await serverKeyIdFor(serverJwk);

let nextId = 1;
async function eventsFor(taskId, count, prevHash) {
  const events = [];
  for (let index = 0; index < count; index++) {
    const event = {
      id: nextId++,
      taskId,
      action: 'accept',
      actorId: ACTOR_ID,
      dataHash: ZERO_HASH,
      signature: null,
      signedAt: null,
      prevHash,
      createdAt: new Date(Date.UTC(2026, 11, 28, 0, 0, nextId)).toISOString(),
    };
    event.entryHash = await computeTaskEventHash(event);
    prevHash = event.entryHash;
    events.push(event);
  }
  return events;
}

async function bundleOf({ seq, prevCid, prevEntryHash, events, tasks, users = [], files = [] }) {
  const content = { events, tasks, users, retiredKeys: [], files };
  const header = {
    kind: REPLICA_BUNDLE_KIND,
    v: 2,
    seq,
    prevCid,
    fromEventId: events[0].id,
    lastEventId: events.at(-1).id,
    eventCount: events.at(-1).id,
    prevEntryHash,
    lastEntryHash: events.at(-1).entryHash,
    createdAt: '2026-12-28T04:00:00.000Z',
    keyId,
    contentHash: await computeReplicaContentHash({ v: 2, ...content }),
  };
  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    serverKeys.privateKey,
    new TextEncoder().encode(buildReplicaStatement(header)),
  );
  return { ...header, signature: Buffer.from(signature).toString('base64'), ...content };
}

const snapshot = (taskId, status, attachments = []) => ({
  task: { id: taskId, status },
  members: [],
  feedbacks: [],
  submissions: [],
  attachments,
});

// Gói 1: nhiệm vụ A mới giao, nhiệm vụ B có một file. Gói 2: A đã hoàn thành (ảnh chụp mới hơn).
const attachment = { id: 'file-b', sha256: '0x' + 'd'.repeat(64) };
const events1 = await eventsFor(TASK_A, 2, ZERO_HASH);
events1.push(...(await eventsFor(TASK_B, 1, events1.at(-1).entryHash)));
const bundle1 = await bundleOf({
  seq: 1,
  prevCid: null,
  prevEntryHash: ZERO_HASH,
  events: events1,
  tasks: [snapshot(TASK_A, 'ASSIGNED'), snapshot(TASK_B, 'ASSIGNED', [attachment])],
  users: [{ id: ACTOR_ID, username: 'an.nv', display_name: 'Cũ', signing_public_key: null }],
  files: [{ attachmentId: 'file-b', sha256: attachment.sha256, status: 'OK', cid: 'bafk-b' }],
});
const events2 = await eventsFor(TASK_A, 1, bundle1.lastEntryHash);
const bundle2 = await bundleOf({
  seq: 2,
  prevCid: 'bafy-1',
  prevEntryHash: bundle1.lastEntryHash,
  events: events2,
  tasks: [snapshot(TASK_A, 'COMPLETED')],
  users: [{ id: ACTOR_ID, username: 'an.nv', display_name: 'Mới', signing_public_key: null }],
});
const items = [
  { cid: 'bafy-1', bundle: bundle1 },
  { cid: 'bafy-2', bundle: bundle2 },
];

test('verifyReplicaSequence: chuỗi gói đúng, kiểm cả chữ ký server khi có khóa', async () => {
  const result = await verifyReplicaSequence(items, { serverPublicKey: serverJwk });
  assert.equal(result.ok, true);
  assert.equal(result.bundleCount, 2);
  assert.equal(result.serverSignatureChecked, true);
  assert.equal(result.unverifiableSignatures, 4); // 4 dòng chưa ký
  assert.equal((await verifyReplicaSequence(items)).serverSignatureChecked, false);
});

test('verifyReplicaSequence: thiếu gói, gói lạ chen vào, sai khóa server đều dừng ngay', async () => {
  assert.equal((await verifyReplicaSequence([items[1]])).reason, 'NOT_FIRST');
  const otherKeys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  const otherJwk = await crypto.subtle.exportKey('jwk', otherKeys.publicKey);
  const wrongKey = await verifyReplicaSequence(items, { serverPublicKey: otherJwk });
  assert.equal(wrongKey.reason, 'BAD_SIGNATURE');
  assert.equal(wrongKey.seq, 1);
  // Gói 2 bị trỏ sang một gói 1 khác
  const forked = await verifyReplicaSequence([
    items[0],
    { cid: 'bafy-2', bundle: { ...bundle2, prevCid: 'bafy-khac' } },
  ]);
  assert.equal(forked.ok, false);
  assert.equal(forked.seq, 2);
});

test('mergeReplicaBundles: nhật ký nối liền, ảnh chụp mới nhất của nhiệm vụ và tài khoản thắng', () => {
  const merged = mergeReplicaBundles(items);
  assert.deepEqual(
    merged.events.map(event => event.id),
    [...events1, ...events2].map(event => event.id),
  );
  const statusById = Object.fromEntries(merged.tasks.map(({ task }) => [task.id, task.status]));
  assert.deepEqual(statusById, { [TASK_A]: 'COMPLETED', [TASK_B]: 'ASSIGNED' });
  assert.equal(merged.users.length, 1);
  assert.equal(merged.users[0].display_name, 'Mới');
  assert.deepEqual(
    merged.files.map(file => file.cid),
    ['bafk-b'],
  );
  assert.deepEqual(
    merged.bundles.map(({ cid, header }) => [cid, header.seq, 'events' in header]),
    [
      ['bafy-1', 1, false],
      ['bafy-2', 2, false],
    ],
  );
});
