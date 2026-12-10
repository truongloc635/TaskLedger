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
import { consumeTicket, hashTicket } from '../src/ws/tickets.js';
import { config } from '../src/config.js';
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

const ALLOWED_ORIGIN = config.allowedOrigins[0]; // giả làm trình duyệt mở từ giao diện web thật

/**
 * Mở WebSocket bằng vé. Trả { webSocket } khi nâng cấp thành công, hoặc { rejectedStatus } khi
 * server từ chối ở bước bắt tay (401, 403...). origin = null nghĩa là không gửi header Origin.
 */
function openWebSocket(ticket, { origin = ALLOWED_ORIGIN } = {}) {
  return new Promise(resolve => {
    const webSocket = new WebSocket(
      `ws://127.0.0.1:${serverPort}/ws?ticket=${encodeURIComponent(ticket)}`,
      origin ? { origin } : {},
    );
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

// ---------- Vé và bắt tay (không cần MySQL) ----------

test('Vé: băm ra 64 ký tự hex, cùng vé cùng bản băm', () => {
  const ticket = randomBytes(32).toString('base64url');
  assert.match(hashTicket(ticket), /^[0-9a-f]{64}$/);
  assert.equal(hashTicket(ticket), hashTicket(ticket));
  assert.notEqual(hashTicket(ticket), ticket); // database không bao giờ thấy vé gốc
});

test('Vé: sai hình dạng thì trả null ngay, không cần hỏi database', async () => {
  for (const badTicket of [undefined, null, '', 've-bia', 'a'.repeat(44), 12345]) {
    assert.equal(await consumeTicket(badTicket, '127.0.0.1'), null, String(badTicket));
  }
});

test('Bắt tay: thiếu Origin hoặc Origin lạ thì 403, Origin đúng mà vé bịa thì 401', async () => {
  const fakeTicket = randomBytes(32).toString('base64url');
  assert.deepEqual(await openWebSocket(fakeTicket, { origin: null }), { rejectedStatus: 403 });
  assert.deepEqual(await openWebSocket(fakeTicket, { origin: 'https://trang-la.example' }), {
    rejectedStatus: 403,
  });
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

test('Vé: database chỉ lưu bản băm, gắn đúng người và IP', { skip }, async () => {
  const user = await createTestUser();
  const { ticket } = (await requestTicket(user)).body;

  const ticketRows = await query('SELECT ticket_hash, ip, used_at FROM ws_tickets WHERE user_id = ?', [
    user.id,
  ]);
  assert.equal(ticketRows.length, 1);
  assert.equal(ticketRows[0].ticket_hash, hashTicket(ticket));
  assert.equal(ticketRows[0].used_at, null);
  assert.match(ticketRows[0].ip, /127\.0\.0\.1/); // supertest gọi từ chính máy này
});

test('Bắt tay: vé từ IP khác bị từ chối và bị đốt luôn', { skip }, async () => {
  const user = await createTestUser();
  const { ticket } = (await requestTicket(user)).body;
  // Giả như vé được xin từ máy khác (203.0.113.5 là dải IP dành cho tài liệu, không có thật)
  await query('UPDATE ws_tickets SET ip = ? WHERE ticket_hash = ?', ['203.0.113.5', hashTicket(ticket)]);

  assert.deepEqual(await openWebSocket(ticket), { rejectedStatus: 401 });
  const [ticketRow] = await query('SELECT used_at FROM ws_tickets WHERE ticket_hash = ?', [
    hashTicket(ticket),
  ]);
  assert.notEqual(ticketRow.used_at, null); // vé đã lộ thì không còn lần thử thứ hai
});

test('Bắt tay: vé hết hạn hoặc tài khoản vừa bị vô hiệu hóa đều bị từ chối', { skip }, async () => {
  const expiredUser = await createTestUser();
  const expiredTicket = (await requestTicket(expiredUser)).body.ticket;
  await query(
    'UPDATE ws_tickets SET expires_at = CURRENT_TIMESTAMP(3) - INTERVAL 1 SECOND WHERE ticket_hash = ?',
    [hashTicket(expiredTicket)],
  );
  assert.deepEqual(await openWebSocket(expiredTicket), { rejectedStatus: 401 });

  const disabledUser = await createTestUser();
  const disabledTicket = (await requestTicket(disabledUser)).body.ticket;
  await query("UPDATE users SET status = 'DISABLED' WHERE id = ?", [disabledUser.id]);
  assert.deepEqual(await openWebSocket(disabledTicket), { rejectedStatus: 401 });
});

test('Bắt tay: hai kết nối cùng dùng một vé một lúc thì chỉ một bên vào được', { skip }, async () => {
  const user = await createTestUser();
  const { ticket } = (await requestTicket(user)).body;

  const attempts = await Promise.all([openWebSocket(ticket), openWebSocket(ticket)]);

  assert.equal(attempts.filter(attempt => attempt.webSocket).length, 1);
  assert.equal(attempts.filter(attempt => attempt.rejectedStatus === 401).length, 1);
  attempts.find(attempt => attempt.webSocket).webSocket.close();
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

test(
  'Pipeline qua kết nối thật: frame sai nhận tin error, frame quá 16 KB bị đóng 1009',
  { skip },
  async () => {
    const user = await createTestUser();
    const { webSocket } = await openWebSocket((await requestTicket(user)).body.ticket);

    const errorReply = nextMessage(webSocket);
    webSocket.send(JSON.stringify(buildChatSend('khong-phai-uuid')));
    assert.deepEqual(await errorReply, {
      type: 'error',
      code: 'INVALID_FRAME',
      message: 'Tin nhắn sai định dạng.',
    });

    const closeEvent = new Promise(resolve => webSocket.once('close', closeCode => resolve(closeCode)));
    webSocket.send('x'.repeat(16 * 1024 + 1));
    assert.equal(await closeEvent, 1009);
  },
);
