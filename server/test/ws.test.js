// Test gói M08: vé vào WebSocket và chat. Dùng client WebSocket thật (thư viện ws) nối vào một
// server HTTP thật mở trên cổng ngẫu nhiên, như trình duyệt sẽ làm.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomUUID, randomBytes } from 'node:crypto';
import request from 'supertest';
import WebSocket from 'ws';
import { app } from '../src/app.js';
import { attachWebSocket } from '../src/ws/server.js';
import { issueTicket, consumeTicket, TICKET_LIFETIME_MS } from '../src/ws/tickets.js';
import { pool, ping, query } from '../src/db/pool.js';
import { provider } from '../src/chain/provider.js';
import { createSession } from '../src/auth/session.js';

const isDatabaseUp = await ping();
const skip = !isDatabaseUp && 'MySQL chưa chạy';
const RUN_ID = Date.now().toString(36);
let userCounter = 0;

let httpServer;
let serverPort;

before(async () => {
  httpServer = http.createServer(app);
  attachWebSocket(httpServer);
  await new Promise(resolve => httpServer.listen(0, '127.0.0.1', resolve)); // cổng 0: hệ điều hành chọn cổng trống
  serverPort = httpServer.address().port;
});

after(async () => {
  httpServer.closeAllConnections();
  await new Promise(resolve => httpServer.close(resolve));
  if (isDatabaseUp) await query('DELETE FROM users WHERE username LIKE ?', ['m08x\\_%']);
  provider.destroy();
  await pool.end();
});

// ---------- Tiện ích ----------

/** Tài khoản đã thiết lập xong, kèm cookie phiên (như tasks.test.js). */
async function createTestUser({ role = 'STAFF', clearance = 1 } = {}) {
  const user = { id: randomUUID(), username: `m08x_${RUN_ID}${userCounter++}`, role };
  await query(
    "INSERT INTO users (id, username, display_name, password_hash, must_change_password, totp_enabled, role, clearance, status) VALUES (?, ?, 'Người thử chat', 'chua-dung-toi', FALSE, TRUE, ?, ?, 'ACTIVE')",
    [user.id, user.username, role, clearance],
  );
  user.cookie = `tl_at=${(await createSession(user.id)).access}`;
  return user;
}

const requestTicket = user => request(httpServer).get('/api/v1/ws-ticket').set('Cookie', user.cookie);

/**
 * Mở WebSocket bằng vé. Trả { webSocket } khi nâng cấp thành công, hoặc { rejectedStatus } khi
 * server từ chối ở bước bắt tay (401, 403...).
 */
function openWebSocket(ticket) {
  return new Promise(resolve => {
    const webSocket = new WebSocket(`ws://127.0.0.1:${serverPort}/ws?ticket=${encodeURIComponent(ticket)}`);
    webSocket.once('open', () => resolve({ webSocket }));
    webSocket.once('unexpected-response', (_request, response) =>
      resolve({ rejectedStatus: response.statusCode }),
    );
    webSocket.once('error', () => {}); // lỗi đã được xử lý qua unexpected-response
  });
}

/** Chờ tin nhắn tiếp theo (đã parse JSON). */
const nextMessage = webSocket =>
  new Promise(resolve => webSocket.once('message', rawData => resolve(JSON.parse(rawData.toString()))));

const buildChatSend = (taskId, extraFields = {}) => ({
  v: 1,
  type: 'chat.send',
  id: randomUUID(),
  ts: Date.now(),
  nonce: randomBytes(16).toString('base64'),
  taskId,
  payload: { ct: randomBytes(40).toString('base64'), iv: randomBytes(12).toString('base64') },
  ...extraFields,
});

// ---------- Vé (không cần MySQL) ----------

test('Vé: đổi được đúng một lần, lần hai trả null', () => {
  const ticket = issueTicket({ id: 'user-1', role: 'STAFF' });
  assert.deepEqual(consumeTicket(ticket), { userId: 'user-1', role: 'STAFF' });
  assert.equal(consumeTicket(ticket), null);
});

test('Vé: vé bịa và vé hết hạn đều trả null', t => {
  assert.equal(consumeTicket('ve-bia'), null);
  assert.equal(consumeTicket(undefined), null);

  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const ticket = issueTicket({ id: 'user-1', role: 'STAFF' });
  t.mock.timers.tick(TICKET_LIFETIME_MS + 1);
  assert.equal(consumeTicket(ticket), null);
});

test('Bắt tay: không có vé hoặc vé bịa thì bị từ chối 401, không mở kết nối', async () => {
  assert.deepEqual(await openWebSocket(''), { rejectedStatus: 401 });
  assert.deepEqual(await openWebSocket('ve-bia'), { rejectedStatus: 401 });
});

// ---------- Vé + chat (cần MySQL để có tài khoản và phiên) ----------

test(
  'ws-ticket: chưa đăng nhập thì 401, đăng nhập thì nhận vé 32 byte không lưu cache',
  { skip },
  async () => {
    assert.equal((await request(httpServer).get('/api/v1/ws-ticket')).status, 401);

    const user = await createTestUser();
    const response = await requestTicket(user);
    assert.equal(response.status, 200);
    assert.equal(Buffer.from(response.body.ticket, 'base64url').length, 32);
    assert.equal(response.body.expiresInSeconds, 30);
    assert.equal(response.headers['cache-control'], 'no-store');
  },
);

test('Bắt tay: vé dùng lần hai bị từ chối', { skip }, async () => {
  const user = await createTestUser();
  const { ticket } = (await requestTicket(user)).body;

  const firstAttempt = await openWebSocket(ticket);
  assert.ok(firstAttempt.webSocket);
  firstAttempt.webSocket.close();

  assert.deepEqual(await openWebSocket(ticket), { rejectedStatus: 401 });
});

test('Chat: hai client nhận tin của nhau, senderId là người gửi thật', { skip }, async () => {
  const [firstUser, secondUser] = [await createTestUser(), await createTestUser()];
  const { webSocket: firstSocket } = await openWebSocket((await requestTicket(firstUser)).body.ticket);
  const { webSocket: secondSocket } = await openWebSocket((await requestTicket(secondUser)).body.ticket);

  const taskId = randomUUID();
  // Kẻ gửi khai senderId của người khác: server phải bỏ qua và đóng dấu người gửi thật
  const sentFrame = buildChatSend(taskId, { senderId: secondUser.id });
  const receivedBySecond = nextMessage(secondSocket);
  firstSocket.send(JSON.stringify(sentFrame));
  const chatMessage = await receivedBySecond;

  assert.equal(chatMessage.type, 'chat.message');
  assert.equal(chatMessage.id, sentFrame.id);
  assert.equal(chatMessage.senderId, firstUser.id);
  assert.equal(chatMessage.ct, sentFrame.payload.ct);
  firstSocket.close();
  secondSocket.close();
});
