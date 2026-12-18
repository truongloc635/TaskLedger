// Kiểm thử chế độ CHẠY TÁCH (GĐ2 microservice): gateway + identity-, task-, ledger-service.
//
// Dựng cả bốn app trong CÙNG tiến trình test nhưng mỗi app một cổng riêng, và TASKLEDGER_MODE=services:
// task và ledger chỉ biết identity qua HTTP (adapter infra/http), không gọi hàm. Mọi request đi vào
// gateway như trình duyệt thật, nên test đi qua đúng đường: gateway -> service -> API nội bộ.
// Biến môi trường phải đặt TRƯỚC khi nạp config, nên các module server được import động.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import WebSocket from 'ws';

const tempDir = mkdtempSync(path.join(tmpdir(), 'taskledger-services-test-'));
Object.assign(process.env, {
  TASKLEDGER_MODE: 'services',
  INTERNAL_SERVICE_TOKEN: randomBytes(32).toString('hex'),
  IDENTITY_SERVICE_PORT: '18601',
  TASK_SERVICE_PORT: '18602',
  LEDGER_SERVICE_PORT: '18603',
  LEDGER_WALLET_KEY_FILE: path.join(tempDir, 'wallet.key'),
  LEDGER_DEPLOYMENT_FILE: path.join(tempDir, 'deployment.json'),
  LEDGER_ANCHOR_INTERVAL_MINUTES: '0',
});

const { config } = await import('../src/platform/config.js');
const { pool, ping, query } = await import('../src/platform/pool.js');
const { INTERNAL_TOKEN_HEADER } = await import('../src/platform/internalHttp.js');
const { listenService } = await import('../src/platform/serviceApp.js');
const { buildIdentityServiceApp } = await import('../src/identity/service.js');
const { buildTaskServiceApp } = await import('../src/task/service.js');
const { buildLedgerServiceApp } = await import('../src/ledger/service.js');
const { attachWebSocket } = await import('../src/task/index.js');
const { gatewayApp } = await import('../src/gateway/app.js');
const { proxyUpgrade } = await import('../src/gateway/proxy.js');
const { createSession } = await import('../src/identity/infra/sessionStore.js');

const isDatabaseUp = await ping();
const skip = !isDatabaseUp && 'MySQL chưa chạy';
const CSRF = 'csrf-cua-test-services-0123456789abcdefghijkl';
const RUN_ID = Date.now().toString(36);
let userCounter = 0;
const servers = [];
let gateway; // server HTTP của gateway (test dùng HTTP thường; bản chạy thật là HTTPS)

const listening = server =>
  new Promise(resolve => (server.listening ? resolve() : server.once('listening', resolve)));

before(async () => {
  const taskServer = listenService('task', buildTaskServiceApp(), config.services.task.port);
  attachWebSocket(taskServer);
  servers.push(
    listenService('identity', buildIdentityServiceApp(), config.services.identity.port),
    taskServer,
    listenService('ledger', buildLedgerServiceApp(), config.services.ledger.port),
  );
  gateway = http.createServer(gatewayApp);
  gateway.on('upgrade', (req, socket, head) => proxyUpgrade(req, socket, head, config.services.task.url));
  servers.push(gateway);
  gateway.listen(0, '127.0.0.1');
  await Promise.all(servers.map(listening));
});

after(async () => {
  if (isDatabaseUp) await query('DELETE FROM users WHERE username LIKE ?', ['svcx\\_%']);
  for (const server of servers) {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
  }
  await pool.end();
  rmSync(tempDir, { recursive: true, force: true });
});

/** Tài khoản đã xong thiết lập kèm phiên đăng nhập. Cookie gồm cả csrf như trình duyệt thật. */
async function createLoggedInUser(role, clearance, { setupDone = true } = {}) {
  const userId = randomUUID();
  await query(
    "INSERT INTO users (id, username, display_name, password_hash, must_change_password, totp_enabled, role, clearance, status) VALUES (?, ?, 'Người thử service', 'chua-dung-toi', ?, TRUE, ?, ?, 'ACTIVE')",
    [userId, `svcx_${RUN_ID}${userCounter++}`, !setupDone, role, clearance],
  );
  const session = await createSession(userId);
  return { id: userId, cookie: `tl_at=${session.access}; csrf=${CSRF}` };
}

const viaGateway = () => request(gateway);

test('Gateway gộp tình trạng của cả ba service', { skip }, async () => {
  const response = await viaGateway().get('/api/v1/health');
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.services, { identity: true, task: true, ledger: true });
  assert.equal(response.body.ok, true);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.ok(response.headers['content-security-policy'], 'gateway phải gắn header bảo mật');
});

test('API nội bộ: gateway không chuyển ra ngoài; gọi thẳng mà thiếu khóa thì 403', { skip }, async () => {
  assert.equal((await viaGateway().get('/internal/health')).status, 404);
  assert.equal((await viaGateway().get('/api/v1/internal/health')).status, 404);
  const identityUrl = config.services.identity.url;
  assert.equal((await request(identityUrl).get('/internal/health')).status, 403);
  assert.equal(
    (await request(identityUrl).get('/internal/health').set(INTERNAL_TOKEN_HEADER, 'khoa-sai')).status,
    403,
  );
  const withToken = await request(identityUrl)
    .get('/internal/health')
    .set(INTERNAL_TOKEN_HEADER, config.internalToken);
  assert.equal(withToken.status, 200);
  assert.equal(withToken.body.result.service, 'identity');
});

test(
  'Đăng nhập đi qua gateway tới đúng service; task và ledger hỏi identity qua HTTP',
  { skip },
  async () => {
    const leaderUser = await createLoggedInUser('LEADER', 3);
    const adminUser = await createLoggedInUser('ADMIN', null);

    // identity-service
    const me = await viaGateway().get('/api/v1/auth/me').set('Cookie', leaderUser.cookie);
    assert.equal(me.status, 200);
    assert.equal(me.body.user.id, leaderUser.id);

    // task-service: requireAuth gọi POST /internal/authenticate của identity-service
    assert.equal((await viaGateway().get('/api/v1/tasks').set('Cookie', leaderUser.cookie)).status, 200);
    assert.equal((await viaGateway().get('/api/v1/tasks')).status, 401);
    assert.equal(
      (await viaGateway().get('/api/v1/admin/task-events/verify').set('Cookie', leaderUser.cookie)).status,
      403,
    );
    const verify = await viaGateway().get('/api/v1/admin/task-events/verify').set('Cookie', adminUser.cookie);
    assert.equal(verify.status, 200);
    assert.equal(verify.body.ok, true);

    // ledger-service: cũng hỏi identity; chain có thể tắt (503) nhưng không được là 401/403
    const ledgerAsLeader = await viaGateway().get('/api/v1/admin/ledger').set('Cookie', leaderUser.cookie);
    assert.equal(ledgerAsLeader.status, 403);
    const ledgerAsAdmin = await viaGateway().get('/api/v1/admin/ledger').set('Cookie', adminUser.cookie);
    assert.ok([200, 503].includes(ledgerAsAdmin.status), `ledger trả ${ledgerAsAdmin.status}`);
  },
);

test(
  'Lỗi của identity được chuyển nguyên qua task-service (409 đổi tài khoản, 403 chưa thiết lập)',
  { skip },
  async () => {
    const leaderUser = await createLoggedInUser('LEADER', 3);
    const changed = await viaGateway()
      .get('/api/v1/tasks')
      .set('Cookie', leaderUser.cookie)
      .set('X-TaskLedger-User', randomUUID());
    assert.equal(changed.status, 409);
    assert.equal(changed.body.error.code, 'SESSION_USER_CHANGED');

    const newUser = await createLoggedInUser('STAFF', 1, { setupDone: false });
    const notSetUp = await viaGateway().get('/api/v1/tasks').set('Cookie', newUser.cookie);
    assert.equal(notSetUp.status, 403);
    assert.equal(notSetUp.body.error.code, 'SETUP_REQUIRED');
  },
);

test('CSRF bị chặn ngay ở gateway', { skip }, async () => {
  const leaderUser = await createLoggedInUser('LEADER', 3);
  const response = await viaGateway()
    .post('/api/v1/auth/logout')
    .set('Cookie', leaderUser.cookie)
    .set('X-CSRF-Token', 'sai');
  assert.equal(response.status, 403);
  assert.equal(response.body.error.code, 'CSRF_INVALID');
});

test(
  'Adapter HTTP trả đúng kiểu như bản gọi hàm (Map, Date) và hỏi được task-service',
  { skip },
  async () => {
    const leaderUser = await createLoggedInUser('LEADER', 3);
    const { userDirectory } = await import('../src/task/infra/http/identity.js');
    const names = await userDirectory.findDisplayNames([leaderUser.id, randomUUID()]);
    assert.ok(names instanceof Map);
    assert.equal(names.get(leaderUser.id), 'Người thử service');
    assert.equal(names.size, 1);
    const history = await userDirectory.findSigningKeyHistory([leaderUser.id]);
    assert.ok(history instanceof Map);
    assert.deepEqual(history.get(leaderUser.id), { current: null, retired: [] });

    const { taskContext } = await import('../src/identity/infra/http/taskContext.js');
    assert.deepEqual(await taskContext.findOpenTasksAbove(leaderUser.id, 0), []);

    const { taskLog } = await import('../src/ledger/infra/http/taskLog.js');
    const chainHead = await taskLog.readChainHead();
    const [{ last_event_id: lastEventId }] = await query(
      'SELECT last_event_id FROM task_event_chain_head WHERE id = 1',
    );
    assert.equal(chainHead.lastEventId, Number(lastEventId));
  },
);

test(
  'WebSocket chat đi qua gateway tới task-service; vé gắn với IP thật của trình duyệt',
  { skip },
  async () => {
    const staffUser = await createLoggedInUser('STAFF', 1);
    const ticketResponse = await viaGateway().get('/api/v1/ws-ticket').set('Cookie', staffUser.cookie);
    assert.equal(ticketResponse.status, 200);
    const { port } = gateway.address();
    const origin = config.allowedOrigins[0];

    const openSocket = ticket =>
      new Promise(resolve => {
        const webSocket = new WebSocket(`ws://127.0.0.1:${port}/ws?ticket=${encodeURIComponent(ticket)}`, {
          origin,
        });
        webSocket.once('open', () => resolve({ opened: true, webSocket }));
        webSocket.once('unexpected-response', (_req, response) =>
          resolve({ opened: false, status: response.statusCode }),
        );
        webSocket.once('error', () => resolve({ opened: false }));
      });

    const connected = await openSocket(ticketResponse.body.ticket);
    assert.equal(connected.opened, true);
    connected.webSocket.close();
    // Vé chỉ dùng một lần: dùng lại thì task-service từ chối và gateway chuyển nguyên 401 về
    const reused = await openSocket(ticketResponse.body.ticket);
    assert.equal(reused.opened, false);
    assert.equal(reused.status, 401);
  },
);
