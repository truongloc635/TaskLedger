// Kiểm thử phần LEDGER (A GĐ3 microservice): neo mốc chuỗi nhật ký lên chain.
//
//   1. domain/anchorRules.js và application/ledgerService.js: KHÔNG cần MySQL hay chain (port giả).
//   2. infra/chain/anchorRegistry.js với chain Anvil THẬT (docker compose up -d anvil). Chain tắt thì
//      nhóm này được bỏ qua (skip), không làm đỏ cả bộ test trên máy chưa bật Anvil.
//
// Ví và file triển khai của test nằm trong thư mục tạm: mỗi lần chạy là một ví mới, một contract mới,
// không đụng vào contract mà server dev đang dùng. Phải đặt biến môi trường TRƯỚC khi nạp config, nên
// các module của server được import động bên dưới.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const tempDir = mkdtempSync(path.join(tmpdir(), 'taskledger-ledger-test-'));
process.env.LEDGER_WALLET_KEY_FILE = path.join(tempDir, 'wallet.key');
process.env.LEDGER_DEPLOYMENT_FILE = path.join(tempDir, 'deployment.json');
process.on('exit', () => rmSync(tempDir, { recursive: true, force: true }));

const { planAnchor, compareAnchor, summarizeVerification } =
  await import('../src/ledger/domain/anchorRules.js');
const { makeLedgerService } = await import('../src/ledger/application/ledgerService.js');
const { config } = await import('../src/platform/config.js');

const hashOf = digit => '0x' + String(digit).repeat(64);

// ---------- domain ----------

test('planAnchor: nhật ký rỗng thì chưa neo, không có dòng mới thì bỏ qua, có dòng mới thì neo', () => {
  assert.equal(planAnchor({ lastEventId: 0 }, null).reason, 'EMPTY_LOG');
  assert.equal(planAnchor({ lastEventId: 5 }, { lastEventId: 5 }).reason, 'NOTHING_NEW');
  // Database bị reset (id nhỏ hơn mốc đã neo) cũng không neo: contract chỉ nhận id tăng dần
  assert.equal(planAnchor({ lastEventId: 3 }, { lastEventId: 5 }).reason, 'NOTHING_NEW');
  assert.deepEqual(planAnchor({ lastEventId: 6 }, { lastEventId: 5 }), { shouldAnchor: true });
  assert.deepEqual(planAnchor({ lastEventId: 1 }, null), { shouldAnchor: true });
});

test('compareAnchor: khớp hash (không phân biệt hoa thường), mất dòng, lệch hash', () => {
  const anchor = { index: 0, lastEventId: 7, entryHash: '0x' + 'AB'.repeat(32) };
  assert.deepEqual(compareAnchor(anchor, '0x' + 'ab'.repeat(32)), { ok: true });
  assert.equal(compareAnchor(anchor, null).reason, 'ANCHOR_EVENT_MISSING');
  assert.equal(compareAnchor(anchor, hashOf(1)).reason, 'ANCHOR_MISMATCH');
});

test('summarizeVerification: chuỗi đứt được báo trước, rồi tới mốc lệch, rồi mới tới khớp', () => {
  const anchor = { index: 0, lastEventId: 2, eventCount: 2, entryHash: hashOf(2) };
  const matching = [{ anchor, result: { ok: true } }];
  const mismatching = [{ anchor, result: compareAnchor(anchor, hashOf(9)) }];

  assert.equal(summarizeVerification({ ok: false, checkedCount: 2 }, matching).reason, 'CHAIN_BROKEN');
  const mismatchSummary = summarizeVerification({ ok: true, checkedCount: 2 }, mismatching);
  assert.equal(mismatchSummary.ok, false);
  assert.equal(mismatchSummary.reason, 'ANCHOR_MISMATCH');
  assert.equal(mismatchSummary.problems.length, 1);
  const okSummary = summarizeVerification({ ok: true, checkedCount: 5 }, matching);
  assert.equal(okSummary.ok, true);
  assert.equal(okSummary.eventsSinceLatestAnchor, 3);
  assert.equal(summarizeVerification({ ok: true, checkedCount: 0 }, []).checkedAnchors, 0);
});

// ---------- application, với port giả ----------

/** Nhật ký giả trong bộ nhớ: mảng hash, dòng thứ i (đếm từ 1) có hash entryHashes[i-1]. */
function makeFakeTaskLog(entryHashes) {
  return {
    entryHashes,
    readChainHead: async () => ({
      lastEventId: entryHashes.length,
      lastEntryHash: entryHashes.at(-1) ?? '0x' + '0'.repeat(64),
      eventCount: entryHashes.length,
    }),
    findEntryHash: async eventId => entryHashes[eventId - 1] ?? null,
    verifyLog: async () => ({ ok: true, checkedCount: entryHashes.length }),
  };
}

/** Contract giả: giữ mốc trong mảng, đếm số lần gửi giao dịch. */
function makeFakeAnchorRegistry() {
  const anchors = [];
  const registry = {
    anchors,
    submitCount: 0,
    getStatus: async () => ({ chainId: 31337, anchorCount: anchors.length }),
    readLatestAnchor: async () => anchors.at(-1) ?? null,
    readAnchors: async () => [...anchors],
    readBlockTimes: async blockNumbers => new Map(blockNumbers.map(n => [n, '2026-12-18T00:00:00.000Z'])),
    async submitAnchor(fields) {
      registry.submitCount += 1;
      await new Promise(resolve => setTimeout(resolve, 20)); // giao dịch mất một lúc mới xong
      const anchor = { index: anchors.length, ...fields, txHash: '0xtx', blockNumber: anchors.length + 1 };
      anchors.push(anchor);
      return anchor;
    },
  };
  return registry;
}

test('ledgerService.anchorNow: neo khi có dòng mới, lần sau không có gì mới thì không gửi giao dịch', async () => {
  const taskLog = makeFakeTaskLog([hashOf(1), hashOf(2)]);
  const anchorRegistry = makeFakeAnchorRegistry();
  const ledger = makeLedgerService({ taskLog, anchorRegistry });

  const first = await ledger.anchorNow();
  assert.equal(first.anchored, true);
  assert.deepEqual(
    { lastEventId: first.anchor.lastEventId, entryHash: first.anchor.entryHash },
    { lastEventId: 2, entryHash: hashOf(2) },
  );
  const second = await ledger.anchorNow();
  assert.equal(second.anchored, false);
  assert.equal(second.reason, 'NOTHING_NEW');
  assert.equal(anchorRegistry.submitCount, 1);
});

test('ledgerService.anchorNow: job và nút bấm cùng lúc chỉ gửi MỘT giao dịch', async () => {
  const anchorRegistry = makeFakeAnchorRegistry();
  const ledger = makeLedgerService({ taskLog: makeFakeTaskLog([hashOf(1)]), anchorRegistry });
  const [fromJob, fromButton] = await Promise.all([ledger.anchorNow(), ledger.anchorNow()]);
  assert.equal(anchorRegistry.submitCount, 1);
  assert.equal(fromJob, fromButton);
});

test('ledgerService.verifyAgainstChain: viết lại một dòng đã neo (kể cả tính lại cả chuỗi) thì bị bắt', async () => {
  const taskLog = makeFakeTaskLog([hashOf(1), hashOf(2), hashOf(3)]);
  const ledger = makeLedgerService({ taskLog, anchorRegistry: makeFakeAnchorRegistry() });
  await ledger.anchorNow();
  assert.equal((await ledger.verifyAgainstChain()).ok, true);

  // Người có root sửa dòng 2 rồi tính lại hash dòng 2, 3: phép kiểm chuỗi (verifyLog) vẫn "liền"
  taskLog.entryHashes.splice(1, 2, hashOf(7), hashOf(8));
  const result = await ledger.verifyAgainstChain();
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'ANCHOR_MISMATCH');
});

test('ledgerService.getOverview: mốc mới nhất đứng trước, kèm thời điểm của block', async () => {
  const taskLog = makeFakeTaskLog([hashOf(1)]);
  const anchorRegistry = makeFakeAnchorRegistry();
  const ledger = makeLedgerService({ taskLog, anchorRegistry });
  await ledger.anchorNow();
  taskLog.entryHashes.push(hashOf(2));
  await ledger.anchorNow();

  const overview = await ledger.getOverview();
  assert.deepEqual(
    overview.anchors.map(anchor => anchor.lastEventId),
    [2, 1],
  );
  assert.equal(overview.anchors[0].anchoredAt, '2026-12-18T00:00:00.000Z');
});

// ---------- infra: chain Anvil thật ----------

async function isAnvilRunning() {
  try {
    const response = await fetch(config.ledger.rpcUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }),
      signal: AbortSignal.timeout(1500),
    });
    return (await response.json()).result === '0x7a69'; // 31337
  } catch {
    return false;
  }
}
const anvilSkipReason = (await isAnvilRunning()) ? false : 'Anvil chưa chạy (docker compose up -d anvil)';

test(
  'Anvil: triển khai contract, neo, đọc lại, contract từ chối mốc không tăng',
  { skip: anvilSkipReason },
  async () => {
    const anchorRegistry = await import('../src/ledger/infra/chain/anchorRegistry.js');
    const taskLog = makeFakeTaskLog([hashOf(1), hashOf(2)]);
    const ledger = makeLedgerService({ taskLog, anchorRegistry });

    const status = await anchorRegistry.getStatus(); // lần gọi đầu: sinh ví, nạp tiền, triển khai contract
    assert.equal(status.chainId, 31337);
    assert.equal(status.anchorCount, 0);

    const anchored = await ledger.anchorNow();
    assert.equal(anchored.anchored, true);
    assert.match(anchored.anchor.txHash, /^0x[0-9a-f]{64}$/);
    assert.equal(anchored.anchor.entryHash, hashOf(2));

    taskLog.entryHashes.push(hashOf(3));
    await ledger.anchorNow();
    const anchors = await anchorRegistry.readAnchors();
    assert.deepEqual(
      anchors.map(anchor => [anchor.index, anchor.lastEventId, anchor.eventCount]),
      [
        [0, 2, 2],
        [1, 3, 3],
      ],
    );
    assert.equal((await ledger.verifyAgainstChain()).ok, true);

    // Gửi thẳng mốc có id không tăng: contract từ chối (409), không ghi gì thêm
    await assert.rejects(
      anchorRegistry.submitAnchor({ lastEventId: 3, eventCount: 3, entryHash: hashOf(3) }),
      error => error.code === 'LEDGER_REJECTED' && /NotIncreasing/.test(error.message),
    );
    assert.equal((await anchorRegistry.getStatus()).anchorCount, 2);

    // Lần sau (server khởi động lại) dùng lại đúng contract đã ghi trong file triển khai
    anchorRegistry.resetConnectionForTest();
    assert.equal((await anchorRegistry.getStatus()).contractAddress, status.contractAddress);
  },
);

test('Chain tắt: báo LEDGER_UNAVAILABLE (503), không treo', async () => {
  // Mô phỏng bằng một cổng không có gì chạy: nạp lại module với RPC trỏ sai trong một process riêng
  // thì phức tạp, nên kiểm thẳng qua child process ngắn.
  const { execFileSync } = await import('node:child_process');
  const script = `
    process.env.LEDGER_RPC_URL = 'http://127.0.0.1:1';
    process.env.LEDGER_WALLET_KEY_FILE = ${JSON.stringify(path.join(tempDir, 'off-wallet.key'))};
    process.env.LEDGER_DEPLOYMENT_FILE = ${JSON.stringify(path.join(tempDir, 'off-deployment.json'))};
    const registry = await import('./src/ledger/infra/chain/anchorRegistry.js');
    try { await registry.getStatus(); console.log('NO_ERROR'); }
    catch (error) { console.log(error.code + ' ' + error.kind); }
  `;
  const output = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: path.resolve(import.meta.dirname, '..'),
    encoding: 'utf8',
    timeout: 15000,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  assert.equal(output.trim(), 'LEDGER_UNAVAILABLE UNAVAILABLE');
});

// ---------- HTTP: /api/v1/admin/ledger, với MySQL thật ----------

const { testApp } = await import('./helpers.js');
const { pool, ping, query } = await import('../src/platform/pool.js');
const { createSession } = await import('../src/identity/infra/sessionStore.js');
const { default: request } = await import('supertest');
const { randomUUID } = await import('node:crypto');

const isDatabaseUp = await ping();
const RUN_ID = Date.now().toString(36);
let userCounter = 0;

/** Tài khoản đã xong thiết lập kèm phiên đăng nhập (như createTestUser của tasks.test.js). */
async function createLoggedInUser(role, clearance) {
  const userId = randomUUID();
  await query(
    "INSERT INTO users (id, username, display_name, password_hash, must_change_password, totp_enabled, role, clearance, status) VALUES (?, ?, 'Người thử ledger', 'chua-dung-toi', FALSE, TRUE, ?, ?, 'ACTIVE')",
    [userId, `ledgx_${RUN_ID}${userCounter++}`, role, clearance],
  );
  const session = await createSession(userId);
  return { id: userId, cookie: `tl_at=${session.access}` };
}

test(
  'HTTP ledger: chỉ Quản trị viên; neo đầu chuỗi thật rồi kiểm với chain thì khớp',
  { skip: (!isDatabaseUp && 'MySQL chưa chạy') || anvilSkipReason },
  async () => {
    // Contract mới cho test này: contract của test Anvil ở trên đang giữ mốc của nhật ký GIẢ.
    rmSync(process.env.LEDGER_DEPLOYMENT_FILE, { force: true });
    (await import('../src/ledger/infra/chain/anchorRegistry.js')).resetConnectionForTest();
    const adminUser = await createLoggedInUser('ADMIN', null);
    const leaderUser = await createLoggedInUser('LEADER', 3);

    assert.equal(
      (await request(testApp).get('/api/v1/admin/ledger').set('Cookie', leaderUser.cookie)).status,
      403,
    );
    assert.equal(
      (await request(testApp).post('/api/v1/admin/ledger/anchor').set('Cookie', leaderUser.cookie)).status,
      403,
    );

    const anchorResponse = await request(testApp)
      .post('/api/v1/admin/ledger/anchor')
      .set('Cookie', adminUser.cookie);
    assert.equal(anchorResponse.status, 200);
    const [{ last_event_id: lastEventId }] = await query(
      'SELECT last_event_id FROM task_event_chain_head WHERE id = 1',
    );
    if (Number(lastEventId) > 0) {
      assert.equal(anchorResponse.body.anchored, true);
      assert.equal(anchorResponse.body.anchor.lastEventId, Number(lastEventId));
    } else {
      assert.equal(anchorResponse.body.reason, 'EMPTY_LOG');
    }

    const overview = await request(testApp).get('/api/v1/admin/ledger').set('Cookie', adminUser.cookie);
    assert.equal(overview.status, 200);
    assert.match(overview.body.contractAddress, /^0x[0-9a-fA-F]{40}$/);
    assert.equal(overview.body.anchors.length, Number(lastEventId) > 0 ? 1 : 0);

    const verifyResponse = await request(testApp)
      .get('/api/v1/admin/ledger/verify')
      .set('Cookie', adminUser.cookie);
    assert.equal(verifyResponse.status, 200);
    assert.equal(verifyResponse.body.ok, true, verifyResponse.body.message);
  },
);

test('dọn dữ liệu thử của ledger', { skip: !isDatabaseUp && 'MySQL chưa chạy' }, async () => {
  await query('DELETE FROM users WHERE username LIKE ?', ['ledgx\\_%']);
});

test('đóng pool MySQL', async () => {
  await pool.end();
});
