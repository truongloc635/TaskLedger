// Kiểm thử BẢN SAO IPFS phía server (A GĐ1 bản sao).
//
//   1. domain/replicaRules.js và application/replicaService.js: KHÔNG cần MySQL hay IPFS (port giả).
//      Gói server dựng ra phải qua được đúng các phép kiểm mà follower sẽ chạy (shared/replicaBundle.js).
//   2. infra/ipfs/ipfsClient.js với node IPFS THẬT (docker compose up -d ipfs). IPFS tắt thì bỏ qua.
//   3. readSegmentAfter và các route HTTP với MySQL thật. Test KHÔNG đóng gói vào database thật:
//      replica_bundles chỉ ghi thêm, gói thử sẽ nằm lại mãi và làm lệch bản sao của máy dev.
//
// Khóa follower phải đặt TRƯỚC khi nạp config, nên các module của server được import động.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';

const FOLLOWER_TOKEN = 'khoa-follower-cua-bo-test-0123456789abcdef';
process.env.REPLICA_FOLLOWER_TOKEN = FOLLOWER_TOKEN;

const {
  ZERO_HASH,
  canonicalJson,
  computeTaskEventHash,
  serverKeyIdFor,
  verifyReplicaBundle,
  verifyReplicaContinuation,
  isReplicaSignedBy,
  replicaHeaderOf,
} = await import('@taskledger/shared');
const { planReplicaBundle } = await import('../src/task/domain/replicaRules.js');
const { makeReplicaService } = await import('../src/task/application/replicaService.js');

const TASK_ID = '11111111-1111-4111-8111-111111111111';
const ACTOR_ID = '22222222-2222-4222-8222-222222222222';
const LEADER_ID = '44444444-4444-4444-8444-444444444444';

// ---------- domain ----------

test('planReplicaBundle: không có dòng mới thì bỏ qua, dòng đầu không móc vào gói trước thì dừng', () => {
  assert.equal(planReplicaBundle(null, { events: [] }).reason, 'NOTHING_NEW');
  const latest = { seq: 2, lastEventId: 9, lastEntryHash: '0x' + 'a'.repeat(64) };
  assert.equal(planReplicaBundle(latest, { events: [] }).reason, 'NOTHING_NEW');
  assert.deepEqual(planReplicaBundle(null, { events: [{ id: 1, prevHash: ZERO_HASH }] }), {
    shouldPublish: true,
  });
  assert.deepEqual(planReplicaBundle(latest, { events: [{ id: 10, prevHash: '0x' + 'A'.repeat(64) }] }), {
    shouldPublish: true,
  });
  assert.equal(
    planReplicaBundle(latest, { events: [{ id: 10, prevHash: '0x' + 'b'.repeat(64) }] }).reason,
    'REPLICA_FORK',
  );
  assert.equal(
    planReplicaBundle(null, { events: [{ id: 1, prevHash: '0x' + 'b'.repeat(64) }] }).reason,
    'REPLICA_FORK',
  );
});

// ---------- application, với port giả ----------

/** Nối thêm `count` dòng vào cuối nhật ký giả, móc vào dòng cuối như insertTaskEvent thật. */
async function appendFakeEvents(events, count) {
  for (let index = 0; index < count; index++) {
    const id = events.length + 1;
    const event = {
      id,
      taskId: TASK_ID,
      action: id === 1 ? 'create' : 'accept',
      actorId: ACTOR_ID,
      dataHash: ZERO_HASH,
      signature: null,
      signedAt: null,
      prevHash: events.at(-1)?.entryHash ?? ZERO_HASH,
      createdAt: new Date(Date.UTC(2026, 11, 28, 0, 0, id)).toISOString(),
    };
    event.entryHash = await computeTaskEventHash(event);
    events.push(event);
  }
  return events;
}
const makeFakeLog = count => appendFakeEvents([], count);

/** Repository giả: nhật ký trong mảng, sổ gói trong mảng, file đính kèm của nhiệm vụ trong fakeAttachments. */
function makeFakeReplicas(events, fakeAttachments = []) {
  const records = [];
  return {
    events,
    records,
    readLatestBundle: async () => records.at(-1) ?? null,
    listRecentBundles: async limit => records.slice(-limit).reverse(),
    readSegmentAfter: async (afterEventId, limit) => {
      const segmentEvents = events.filter(event => event.id > afterEventId).slice(0, limit);
      const lastId = segmentEvents.at(-1)?.id ?? 0;
      return {
        events: segmentEvents,
        tasks: segmentEvents.length
          ? [
              {
                task: { id: TASK_ID, leader_id: LEADER_ID, submitter_id: ACTOR_ID, enc_title: { ct: 'AAA' } },
                members: [{ task_id: TASK_ID, user_id: ACTOR_ID }],
                feedbacks: [],
                submissions: [],
                attachments: fakeAttachments,
              },
            ]
          : [],
        eventCount: events.filter(event => event.id <= lastId).length,
      };
    },
    insertBundle: async record => {
      if (records.some(existing => existing.seq === record.seq)) throw new Error('ER_DUP_ENTRY');
      records.push(record);
    },
  };
}

/** Node IPFS giả: giữ byte theo CID giả, đếm số lần đưa lên. */
function makeFakeIpfs() {
  const stored = new Map();
  return {
    stored,
    addCount: 0,
    available: true,
    async addAndPin(bytes) {
      if (!this.available) throw Object.assign(new Error('IPFS tắt'), { code: 'REPLICA_UNAVAILABLE' });
      this.addCount++;
      const cid = `bafy-gia-${stored.size + 1}`;
      stored.set(cid, bytes);
      return cid;
    },
    async getNodeStatus() {
      if (!this.available) throw new Error('IPFS tắt');
      return { peerId: '12D3KooWGia', connectedPeers: 1 };
    },
  };
}

// Khóa ký giả của "server": cùng định dạng chữ ký với serverSigningKey.js (P-256, r ‖ s, Base64)
const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const { crv, kty, x, y } = publicKey.export({ format: 'jwk' });
const serverPublicJwk = { crv, kty, x, y };
const fakeSigner = {
  getServerSigningKey: async () => ({ keyId: await serverKeyIdFor(serverPublicJwk) }),
  signWithServerKey: async statement =>
    sign('sha256', Buffer.from(statement), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64'),
};
const fakeTaskEvents = events => ({
  readChainHeadSnapshot: async () => ({
    lastEventId: events.at(-1)?.id ?? 0,
    lastEntryHash: events.at(-1)?.entryHash ?? ZERO_HASH,
    eventCount: events.length,
  }),
});

/** Danh bạ giả: trả phần công khai của mọi id được hỏi, ghi lại các lần hỏi. */
function makeFakeDirectory() {
  return {
    askedUserIds: [],
    async findReplicaProfiles(userIds) {
      this.askedUserIds.push(userIds);
      return {
        userRows: userIds.map(id => ({
          id,
          username: `u-${id.slice(0, 4)}`,
          signing_public_key: null,
          created_at: new Date(0),
        })),
        retiredRows: [],
      };
    },
  };
}

/** Ổ đĩa giả: storage_key -> byte. Thiếu key thì báo lỗi như file không còn. */
const makeFakeFiles = filesByKey => ({
  read: async storageKey => {
    if (!filesByKey.has(storageKey)) throw new Error('ENOENT');
    return filesByKey.get(storageKey);
  },
});

function makeService(events, { maxEventsPerBundle = 500, attachments = [], filesByKey = new Map() } = {}) {
  const replicas = makeFakeReplicas(events, attachments);
  const ipfs = makeFakeIpfs();
  const directory = makeFakeDirectory();
  const service = makeReplicaService({
    replicas,
    ipfs,
    signer: fakeSigner,
    taskEvents: fakeTaskEvents(events),
    directory,
    files: makeFakeFiles(filesByKey),
    maxEventsPerBundle,
  });
  return { service, replicas, ipfs, directory };
}

/** Đọc lại gói từ IPFS giả như follower làm. */
const bundleAt = (ipfs, cid) => JSON.parse(new TextDecoder().decode(ipfs.stored.get(cid)));

test('replicaService: gói dựng ra qua được mọi phép kiểm của follower, lần sau không có gì mới', async () => {
  const events = await makeFakeLog(3);
  const { service, replicas, ipfs } = makeService(events);

  const result = await service.publishNow();
  assert.equal(result.published, true);
  assert.equal(replicas.records.length, 1);
  const [record] = replicas.records;
  assert.equal(record.seq, 1);
  assert.equal(record.lastEventId, 3);
  assert.equal(record.eventCount, 3);

  const bundle = bundleAt(ipfs, record.cid);
  // Byte đưa lên chính là JSON chuẩn: tải về canonicalJson lại vẫn ra đúng các byte đó
  assert.equal(canonicalJson(bundle), new TextDecoder().decode(ipfs.stored.get(record.cid)));
  assert.deepEqual(await verifyReplicaBundle(bundle), { ok: true });
  assert.deepEqual(verifyReplicaContinuation(null, bundle), { ok: true });
  assert.equal(await isReplicaSignedBy(bundle, serverPublicJwk), true);

  const again = await service.publishNow();
  assert.equal(again.published, false);
  assert.equal(again.reason, 'NOTHING_NEW');
  assert.equal(ipfs.addCount, 1);
});

test('replicaService: nhiều dòng thì chia nhiều gói, các gói móc nối đúng vào nhau', async () => {
  const events = await makeFakeLog(7);
  const { service, replicas, ipfs } = makeService(events, { maxEventsPerBundle: 3 });

  const result = await service.publishNow();
  assert.equal(result.bundles.length, 3); // 3 + 3 + 1 dòng
  assert.deepEqual(
    replicas.records.map(record => [record.seq, record.fromEventId, record.lastEventId]),
    [
      [1, 1, 3],
      [2, 4, 6],
      [3, 7, 7],
    ],
  );
  // Follower nhận lần lượt từng gói
  let held = null;
  for (const record of replicas.records) {
    const bundle = bundleAt(ipfs, record.cid);
    assert.deepEqual(await verifyReplicaBundle(bundle), { ok: true });
    assert.deepEqual(verifyReplicaContinuation(held, bundle), { ok: true });
    held = { ...replicaHeaderOf(bundle), cid: record.cid };
  }

  // Có thêm dòng mới: gói số 4 nối tiếp gói số 3
  await appendFakeEvents(events, 2);
  await service.publishNow();
  const fourth = bundleAt(ipfs, replicas.records.at(-1).cid);
  assert.equal(fourth.seq, 4);
  assert.deepEqual(verifyReplicaContinuation(held, fourth), { ok: true });
});

test('replicaService (v2): gói kèm phần công khai của mọi người liên quan và CID từng file', async () => {
  const { createHash } = await import('node:crypto');
  const sha = bytes => '0x' + createHash('sha256').update(bytes).digest('hex');
  const goodBytes = new TextEncoder().encode('ban-ma-file-1');
  const attachments = [
    {
      id: 'att-ok',
      storage_key: 'k-ok',
      sha256: sha(goodBytes),
      size_bytes: goodBytes.length,
      owner_id: LEADER_ID,
    },
    { id: 'att-mat', storage_key: 'k-mat', sha256: sha(goodBytes), size_bytes: 13, owner_id: LEADER_ID },
    { id: 'att-sua', storage_key: 'k-sua', sha256: sha(goodBytes), size_bytes: 13, owner_id: ACTOR_ID },
  ];
  const filesByKey = new Map([
    ['k-ok', goodBytes],
    ['k-sua', new TextEncoder().encode('bi-sua-tren-dia')],
  ]);
  const { service, replicas, ipfs, directory } = makeService(await makeFakeLog(2), {
    attachments,
    filesByKey,
  });

  const result = await service.publishNow();
  assert.equal(result.published, true);
  // File mất hay bị sửa trên đĩa: gói vẫn lên, nhưng báo ra và KHÔNG đưa bản hỏng lên IPFS
  assert.deepEqual(
    result.fileProblems.map(file => [file.attachmentId, file.status]),
    [
      ['att-mat', 'MISSING'],
      ['att-sua', 'HASH_MISMATCH'],
    ],
  );
  const bundle = bundleAt(ipfs, replicas.records[0].cid);
  assert.equal(bundle.v, 2);
  assert.deepEqual(await verifyReplicaBundle(bundle), { ok: true });
  const okFile = bundle.files.find(file => file.attachmentId === 'att-ok');
  assert.deepEqual(ipfs.stored.get(okFile.cid), goodBytes);
  assert.equal(bundle.files.filter(file => file.cid).length, 1);

  // Hỏi danh bạ một lần, đủ người làm, Lãnh đạo, thành viên; Date đã thành chuỗi ISO
  assert.deepEqual(directory.askedUserIds, [[ACTOR_ID, LEADER_ID].sort()]);
  assert.equal(bundle.users.length, 2);
  assert.equal(bundle.users[0].created_at, new Date(0).toISOString());
  assert.equal('password_hash' in bundle.users[0], false);
});

test('replicaService: job và nút bấm cùng lúc chỉ đóng MỘT gói', async () => {
  const { service, replicas } = makeService(await makeFakeLog(2));
  const [first, second] = await Promise.all([service.publishNow(), service.publishNow()]);
  assert.equal(first, second);
  assert.equal(replicas.records.length, 1);
});

test('replicaService: nhật ký đã gửi đi bị viết lại (kể cả tính lại cả chuỗi) thì KHÔNG đóng gói tiếp', async () => {
  const events = await makeFakeLog(3);
  const { service, replicas, ipfs } = makeService(events);
  await service.publishNow();

  // Root sửa dòng 2 rồi tính lại hash dòng 2, 3, rồi có thêm dòng 4 móc vào chuỗi đã sửa
  events[1].actorId = '33333333-3333-4333-8333-333333333333';
  events[1].entryHash = await computeTaskEventHash(events[1]);
  events[2].prevHash = events[1].entryHash;
  events[2].entryHash = await computeTaskEventHash(events[2]);
  await appendFakeEvents(events, 1);

  const result = await service.publishNow();
  assert.equal(result.published, false);
  assert.equal(result.reason, 'REPLICA_FORK');
  assert.equal(replicas.records.length, 1);
  assert.equal(ipfs.addCount, 1);
});

test('replicaService: chuỗi hash trong database đã đứt thì không đưa gói hỏng ra ngoài', async () => {
  const events = await makeFakeLog(3);
  events[1].action = 'cancel'; // sửa nội dung mà không tính lại hash
  const { service, replicas, ipfs } = makeService(events);
  const result = await service.publishNow();
  assert.equal(result.published, false);
  assert.equal(result.reason, 'REPLICA_LOG_BROKEN');
  assert.equal(ipfs.addCount, 0);
  assert.equal(replicas.records.length, 0);
});

test('replicaService: IPFS tắt thì báo lỗi, không ghi sổ; bật lại thì đóng gói bình thường', async () => {
  const { service, replicas, ipfs } = makeService(await makeFakeLog(2));
  ipfs.available = false;
  await assert.rejects(service.publishNow(), error => error.code === 'REPLICA_UNAVAILABLE');
  assert.equal(replicas.records.length, 0);

  const status = await service.getStatus();
  assert.equal(status.node.available, false);
  assert.equal(status.eventsNotReplicated, 2);
  assert.equal((await service.getHead()).ipfsPeerId, null);

  ipfs.available = true;
  assert.equal((await service.publishNow()).published, true);
  const head = await service.getHead();
  assert.equal(head.head.seq, 1);
  assert.equal(head.ipfsPeerId, '12D3KooWGia');
  assert.equal((await service.getStatus()).eventsNotReplicated, 0);
});

// ---------- infra: node IPFS thật ----------

const ipfsClient = await import('../src/task/infra/ipfs/ipfsClient.js');
const ipfsSkipReason = await ipfsClient
  .getNodeStatus()
  .then(() => false)
  .catch(() => 'IPFS chưa chạy (docker compose up -d ipfs)');

test(
  'IPFS thật: đưa lên rồi đọc lại đúng từng byte, cùng nội dung thì cùng CID',
  { skip: ipfsSkipReason },
  async () => {
    const bytes = new TextEncoder().encode(canonicalJson({ test: 'replica', at: Date.now() }));
    const cid = await ipfsClient.addAndPin(bytes);
    assert.match(cid, /^bafk/); // CID v1, raw-leaves: gói nhỏ là một khối raw
    assert.deepEqual(await ipfsClient.catBytes(cid), bytes);
    assert.equal(await ipfsClient.addAndPin(bytes), cid);
  },
);

// ---------- MySQL thật: đọc đoạn nhật ký và các route HTTP ----------

const { testApp } = await import('./helpers.js');
const { pool, ping, query } = await import('./db.js');
const { createSession } = await import('../src/identity/infra/sessionStore.js');
const { readSegmentAfter } = await import('../src/task/infra/mysql/replicaRepository.js');
const { default: request } = await import('supertest');
const { randomUUID } = await import('node:crypto');

const isDatabaseUp = await ping();
const hasReplicaTable =
  isDatabaseUp &&
  (await query("SELECT COUNT(*) AS n FROM replica_bundles WHERE cid = 'chua-co'").then(
    () => true,
    () => false,
  ));
const databaseSkipReason =
  (!isDatabaseUp && 'MySQL chưa chạy') ||
  (!hasReplicaTable && 'Chưa có bảng replica_bundles (chạy database/09_replica.sql)');

const RUN_ID = Date.now().toString(36);
let userCounter = 0;
async function createLoggedInUser(role, clearance) {
  const userId = randomUUID();
  await query(
    "INSERT INTO users (id, username, display_name, password_hash, must_change_password, totp_enabled, role, clearance, status) VALUES (?, ?, 'Người thử bản sao', 'chua-dung-toi', FALSE, TRUE, ?, ?, 'ACTIVE')",
    [userId, `replx_${RUN_ID}${userCounter++}`, role, clearance],
  );
  const session = await createSession(userId);
  return { id: userId, cookie: `tl_at=${session.access}` };
}

test(
  'readSegmentAfter (MySQL thật): đoạn đầu móc vào đầu chuỗi, entry_hash tính lại khớp',
  { skip: databaseSkipReason },
  async () => {
    const segment = await readSegmentAfter(0, 50);
    if (segment.events.length === 0) return; // database trống: không có gì để kiểm
    assert.equal(segment.events[0].prevHash, ZERO_HASH);
    for (const event of segment.events) {
      assert.equal(await computeTaskEventHash(event), event.entryHash, `dòng #${event.id}`);
    }
    assert.equal(segment.eventCount, segment.events.length);
    // Ảnh chụp nhiệm vụ: chỉ nhiệm vụ có trong đoạn, Date đã thành chuỗi ISO
    const taskIds = new Set(segment.events.map(event => event.taskId));
    for (const snapshot of segment.tasks) {
      assert.ok(taskIds.has(snapshot.task.id));
      assert.equal(typeof snapshot.task.created_at, 'string');
      assert.ok(Array.isArray(snapshot.members) && Array.isArray(snapshot.attachments));
    }
  },
);

test(
  'HTTP bản sao: trang quản trị chỉ cho ADMIN; /replica/head cần đúng khóa follower',
  { skip: databaseSkipReason },
  async () => {
    const adminUser = await createLoggedInUser('ADMIN', null);
    const leaderUser = await createLoggedInUser('LEADER', 3);

    assert.equal(
      (await request(testApp).get('/api/v1/admin/replica').set('Cookie', leaderUser.cookie)).status,
      403,
    );
    assert.equal(
      (await request(testApp).post('/api/v1/admin/replica/publish').set('Cookie', leaderUser.cookie)).status,
      403,
    );
    assert.equal((await request(testApp).get('/api/v1/admin/replica')).status, 401);

    const status = await request(testApp).get('/api/v1/admin/replica').set('Cookie', adminUser.cookie);
    assert.equal(status.status, 200);
    assert.equal(typeof status.body.node.available, 'boolean');
    assert.ok(Array.isArray(status.body.bundles));
    assert.equal(typeof status.body.eventsNotReplicated, 'number');
    assert.equal(typeof status.body.intervalMinutes, 'number'); // trang Bản sao (GĐ4) hiện chu kỳ

    assert.equal((await request(testApp).get('/api/v1/replica/head')).status, 401);
    assert.equal(
      (await request(testApp).get('/api/v1/replica/head').set('Authorization', 'Bearer sai-khoa')).status,
      401,
    );
    const head = await request(testApp)
      .get('/api/v1/replica/head')
      .set('Authorization', `Bearer ${FOLLOWER_TOKEN}`);
    assert.equal(head.status, 200);
    assert.ok('head' in head.body && 'ipfsPeerId' in head.body);
  },
);

test(
  'findReplicaProfiles (MySQL thật): chỉ có cột công khai, không bao giờ có bí mật',
  { skip: databaseSkipReason },
  async () => {
    const { userDirectory } = await import('../src/task/infra/identity.js');
    const staffUser = await createLoggedInUser('STAFF', 2);
    const { userRows, retiredRows } = await userDirectory.findReplicaProfiles([staffUser.id, staffUser.id]);
    assert.equal(userRows.length, 1);
    assert.deepEqual(Object.keys(userRows[0]).sort(), [
      'clearance',
      'created_at',
      'display_name',
      'id',
      'public_key',
      'role',
      'signing_public_key',
      'status',
      'username',
    ]);
    assert.deepEqual(retiredRows, []);
    assert.deepEqual(await userDirectory.findReplicaProfiles([]), { userRows: [], retiredRows: [] });
  },
);

test('dọn dữ liệu thử của bản sao', { skip: !isDatabaseUp && 'MySQL chưa chạy' }, async () => {
  await query('DELETE FROM users WHERE username LIKE ?', ['replx\\_%']);
});

test('đóng pool MySQL', async () => {
  await pool.end();
});
