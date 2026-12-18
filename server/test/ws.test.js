// Test gói M08: vé vào WebSocket và chat. Dùng client WebSocket thật (thư viện ws) nối vào một
// server HTTP thật mở trên cổng ngẫu nhiên, như trình duyệt sẽ làm.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import request from 'supertest';
import WebSocket from 'ws';
import { app } from '../src/app.js';
import { attachWebSocket } from '../src/task/present/ws/server.js';
import { hashTicket } from '../src/task/application/wsTicketService.js';
import { wsTicketService } from '../src/task/index.js';
import { config } from '../src/platform/config.js';
import { pool, ping, query, taskDb, testUserIds, placeholdersFor } from './db.js';

const { withTransaction } = taskDb; // purgeChat chạy trong transaction của schema task (GĐ2c)
import { purgeChat } from '../src/task/infra/realtime/chatClosing.js';
import { createSession } from '../src/identity/infra/sessionStore.js';
import { realtime } from '../src/task/wiring.js';
import { identityHooks } from '../src/task/index.js';
import { generateSigningKeyPair, signActionBody } from './actionSigning.js';

const isDatabaseUp = await ping();
const skip = !isDatabaseUp && 'MySQL chưa chạy';
const RUN_ID = Date.now().toString(36);
let userCounter = 0;

let httpServer;
let serverPort;

before(async () => {
  httpServer = http.createServer(app);
  // Rút ngắn nhịp tim (ping 200 ms, chờ pong 200 ms) để test được việc đóng kết nối chết mà không phải
  // chờ 40 giây. Client ws bình thường tự trả lời pong nên các test khác không bị ảnh hưởng.
  attachWebSocket(httpServer, { heartbeat: { pingIntervalMs: 200, pongTimeoutMs: 200 } });
  await new Promise(resolve => httpServer.listen(0, '127.0.0.1', resolve)); // cổng 0: hệ điều hành chọn cổng trống
  serverPort = httpServer.address().port;
});

after(async () => {
  httpServer.closeAllConnections();
  await new Promise(resolve => httpServer.close(resolve));
  if (isDatabaseUp) {
    // Xóa nhiệm vụ trước (task_members, messages tự xóa theo, ON DELETE CASCADE), rồi mới xóa tài khoản
    // GĐ2c: users và tasks khác schema: lấy id tài khoản thử trước
    const userIds = await testUserIds('m08x\\_%');
    if (userIds.length > 0) {
      await query('DELETE FROM tasks WHERE leader_id IN (' + placeholdersFor(userIds) + ')', userIds);
    }
    await query('DELETE FROM users WHERE username LIKE ?', ['m08x\\_%']);
  }
  await pool.end();
});

// ---------- Tiện ích ----------

/** Tài khoản đã thiết lập xong, kèm cookie phiên (như tasks.test.js). */
async function createTestUser({ role = 'STAFF', clearance = 1 } = {}) {
  // A GĐ6: kèm khóa ký để Lãnh đạo ký được hành động Hoàn thành.
  const user = {
    id: randomUUID(),
    username: `m08x_${RUN_ID}${userCounter++}`,
    role,
    ...generateSigningKeyPair(),
  };
  await query(
    "INSERT INTO users (id, username, display_name, password_hash, must_change_password, totp_enabled, role, clearance, status, signing_public_key) VALUES (?, ?, 'Người thử chat', 'chua-dung-toi', FALSE, TRUE, ?, ?, 'ACTIVE', ?)",
    [user.id, user.username, role, clearance, JSON.stringify(user.signingPublicKey)],
  );
  user.cookie = `tl_at=${(await createSession(user.id)).access}`;
  return user;
}

/**
 * Tạo nhiệm vụ thẳng trong database (cách tạo qua API đã có test ở M05). Mặc định: ASSIGNED, cấp mật
 * 1, mọi thành viên đều đủ cấp mật.
 */
async function createTestTask({ leaderUser, memberUsers, classification = 1, status = 'ASSIGNED' }) {
  const taskId = randomUUID();
  const fakeJson = JSON.stringify({ ct: 'AAAA', iv: 'AAAA' });
  await query(
    'INSERT INTO tasks (id, leader_id, submitter_id, classification, enc_title, enc_description, form_hash, leader_key_wrap, deadline, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(3) + INTERVAL 7 DAY, ?)',
    [
      taskId,
      leaderUser.id,
      memberUsers[0].id,
      classification,
      fakeJson,
      fakeJson,
      '0x' + '0'.repeat(64),
      fakeJson,
      status,
    ],
  );
  for (const memberUser of memberUsers) {
    await query('INSERT INTO task_members (task_id, user_id, key_wrap) VALUES (?, ?, ?)', [
      taskId,
      memberUser.id,
      fakeJson,
    ]);
  }
  return taskId;
}

/** Mở kết nối cho user (xin vé rồi bắt tay). */
async function connectAs(user) {
  const { webSocket } = await openWebSocket((await requestTicket(user)).body.ticket);
  assert.ok(webSocket, 'phải mở được kết nối');
  return webSocket;
}

/** Gửi room.join và trả tin server trả lời (room.joined hoặc error). */
async function joinRoomAs(webSocket, taskId) {
  const reply = nextMessage(webSocket);
  webSocket.send(JSON.stringify(buildClientFrame('room.join', taskId)));
  return reply;
}

/** Chờ xem trong khoảng waitMs có tin nào tới không; trả mảng tin đã nhận. */
function collectMessagesFor(webSocket, waitMs) {
  const received = [];
  const onMessage = rawData => received.push(JSON.parse(rawData.toString()));
  webSocket.on('message', onMessage);
  return new Promise(resolve =>
    setTimeout(() => {
      webSocket.off('message', onMessage);
      resolve(received);
    }, waitMs),
  );
}

const requestTicket = user => request(httpServer).get('/api/v1/ws-ticket').set('Cookie', user.cookie);

const ALLOWED_ORIGIN = config.allowedOrigins[0]; // giả làm trình duyệt mở từ giao diện web thật

/**
 * Mở WebSocket bằng vé. Trả { webSocket } khi nâng cấp thành công, hoặc { rejectedStatus } khi
 * server từ chối ở bước bắt tay (401, 403...). origin = null nghĩa là không gửi header Origin.
 */
function openWebSocket(ticket, { origin = ALLOWED_ORIGIN, autoPong = true } = {}) {
  return new Promise(resolve => {
    const webSocket = new WebSocket(`ws://127.0.0.1:${serverPort}/ws?ticket=${encodeURIComponent(ticket)}`, {
      ...(origin && { origin }),
      autoPong, // false: giả làm kết nối "chết lặng", không trả lời ping
    });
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

/** Frame client tối thiểu (room.join, room.leave...): phần chung của mục 9.2. */
const buildClientFrame = (type, taskId) => ({
  v: 1,
  type,
  id: randomUUID(),
  ts: Date.now(),
  nonce: randomBytes(16).toString('base64'),
  taskId,
});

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
    assert.equal(await wsTicketService.consumeTicket(badTicket, '127.0.0.1'), null, String(badTicket));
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

test('Nghiệm thu 2: vé dùng lần hai bị từ chối', { skip }, async () => {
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

test('Nghiệm thu 2: vé từ IP khác bị từ chối và bị đốt luôn', { skip }, async () => {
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
    'UPDATE ws_tickets SET expires_at = UTC_TIMESTAMP(3) - INTERVAL 1 SECOND WHERE ticket_hash = ?',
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

test(
  'Nghiệm thu 1 và 3: hai người cùng phòng nhận tin của nhau dưới 300 ms, senderId là người gửi thật',
  { skip },
  async () => {
    const leaderUser = await createTestUser({ role: 'LEADER', clearance: 3 });
    const staffUser = await createTestUser();
    const taskId = await createTestTask({ leaderUser, memberUsers: [staffUser] });
    const [leaderSocket, staffSocket] = [await connectAs(leaderUser), await connectAs(staffUser)];

    const joinedReply = await joinRoomAs(staffSocket, taskId);
    assert.equal(joinedReply.type, 'room.joined');
    assert.deepEqual(
      joinedReply.members.map(member => member.id).sort(),
      [leaderUser.id, staffUser.id].sort(),
    );
    assert.equal((await joinRoomAs(leaderSocket, taskId)).type, 'room.joined');

    // Nhân viên khai senderId là Lãnh đạo: server phải bỏ qua, đóng dấu người gửi thật
    const sentFrame = buildChatSend(taskId, { senderId: leaderUser.id });
    const receivedByLeader = nextMessage(leaderSocket);
    const sentAt = performance.now();
    staffSocket.send(JSON.stringify(sentFrame));
    const chatMessage = await receivedByLeader;
    const elapsedMs = performance.now() - sentAt;

    assert.ok(elapsedMs < 300, `mất ${elapsedMs} ms`);
    assert.equal(chatMessage.type, 'chat.message');
    assert.equal(chatMessage.id, sentFrame.id);
    assert.equal(chatMessage.senderId, staffUser.id);
    assert.equal(chatMessage.senderName, 'Người thử chat');
    assert.equal(chatMessage.ct, sentFrame.payload.ct);
    // Database cũng lưu người gửi thật, chỉ có bản mã
    const [storedRow] = await query('SELECT sender_id, task_id, ct FROM messages WHERE id = ?', [
      sentFrame.id,
    ]);
    assert.deepEqual(storedRow, { sender_id: staffUser.id, task_id: taskId, ct: sentFrame.payload.ct });
    leaderSocket.close();
    staffSocket.close();
  },
);

test(
  'Nghiệm thu 2: người ngoài, thiếu cấp mật, Lãnh đạo khác, Quản trị viên đều không join được',
  { skip },
  async () => {
    const leaderUser = await createTestUser({ role: 'LEADER', clearance: 3 });
    const memberUser = await createTestUser({ clearance: 1 });
    const taskId = await createTestTask({ leaderUser, memberUsers: [memberUser], classification: 2 });
    const outsiders = [
      memberUser, // là thành viên nhưng cấp mật 1 < cấp mật nhiệm vụ 2
      await createTestUser({ clearance: 3 }), // đủ cấp mật nhưng không phải thành viên
      await createTestUser({ role: 'LEADER', clearance: 3 }), // Lãnh đạo khác
      await createTestUser({ role: 'ADMIN', clearance: null }), // Quản trị viên không có cấp mật (chk_users_clearance)
    ];

    for (const outsider of outsiders) {
      const webSocket = await connectAs(outsider);
      const reply = await joinRoomAs(webSocket, taskId);
      assert.deepEqual(reply, { type: 'error', code: 'ROOM_NOT_FOUND', message: 'Không tìm thấy nhiệm vụ.' });
      // Lỗi giống hệt khi nhiệm vụ không tồn tại: không lộ nhiệm vụ có thật hay không
      assert.deepEqual(await joinRoomAs(webSocket, randomUUID()), reply);
      webSocket.close();
    }
  },
);

test('Phòng: chưa join thì không gửi được, nhiệm vụ đã kết thúc thì không join được', { skip }, async () => {
  const leaderUser = await createTestUser({ role: 'LEADER', clearance: 3 });
  const staffUser = await createTestUser();
  const openTaskId = await createTestTask({ leaderUser, memberUsers: [staffUser] });
  const closedTaskId = await createTestTask({ leaderUser, memberUsers: [staffUser], status: 'COMPLETED' });
  const staffSocket = await connectAs(staffUser);

  const notInRoomReply = nextMessage(staffSocket);
  staffSocket.send(JSON.stringify(buildChatSend(openTaskId)));
  assert.equal((await notInRoomReply).code, 'NOT_IN_ROOM');
  assert.equal((await joinRoomAs(staffSocket, closedTaskId)).code, 'TASK_CLOSED');
  staffSocket.close();
});

test(
  'Phòng: tin chỉ tới người trong phòng; rời phòng thì thôi nhận; gửi trùng id bị báo',
  { skip },
  async () => {
    const leaderUser = await createTestUser({ role: 'LEADER', clearance: 3 });
    const staffUser = await createTestUser();
    const firstTaskId = await createTestTask({ leaderUser, memberUsers: [staffUser] });
    const secondTaskId = await createTestTask({ leaderUser, memberUsers: [staffUser] });
    const [leaderSocket, staffSocket] = [await connectAs(leaderUser), await connectAs(staffUser)];
    await joinRoomAs(leaderSocket, secondTaskId); // Lãnh đạo chỉ ở phòng thứ hai
    await joinRoomAs(staffSocket, firstTaskId);

    const leaderInbox = collectMessagesFor(leaderSocket, 200);
    const sentFrame = buildChatSend(firstTaskId);
    const staffEcho = nextMessage(staffSocket); // người gửi cũng nhận lại tin của mình
    staffSocket.send(JSON.stringify(sentFrame));
    assert.equal((await staffEcho).type, 'chat.message');
    assert.deepEqual(await leaderInbox, []); // khác phòng thì không nhận, kể cả bản mã

    const duplicateReply = nextMessage(staffSocket);
    staffSocket.send(JSON.stringify(sentFrame));
    assert.equal((await duplicateReply).code, 'DUPLICATE_MESSAGE');

    staffSocket.send(JSON.stringify(buildClientFrame('room.leave', firstTaskId)));
    await joinRoomAs(leaderSocket, firstTaskId);
    const staffInbox = collectMessagesFor(staffSocket, 200);
    leaderSocket.send(JSON.stringify(buildChatSend(firstTaskId)));
    assert.deepEqual(await staffInbox, []); // đã rời phòng
    leaderSocket.close();
    staffSocket.close();
  },
);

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

// ---------- GĐ5: lịch sử chat ----------

/**
 * Chèn thẳng messageCount tin vào database. Cứ 3 tin liền nhau CÙNG created_at tới mili giây, để
 * kiểm phân trang không bỏ sót hay lặp tin khi created_at trùng nhau.
 * Trả danh sách id theo đúng thứ tự cũ đến mới mà server phải trả về.
 */
async function insertTestMessages(taskId, senderId, messageCount) {
  const insertedMessages = [];
  const baseTime = Date.now() - 60 * 60 * 1000;
  for (let index = 0; index < messageCount; index++) {
    const messageId = randomUUID();
    const createdAt = new Date(baseTime + Math.floor(index / 3));
    await query(
      "INSERT INTO messages (id, task_id, sender_id, ts, nonce, ct, iv, kind, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'USER', ?)",
      [
        messageId,
        taskId,
        senderId,
        createdAt.getTime(),
        randomBytes(16).toString('base64'),
        randomBytes(40).toString('base64'),
        randomBytes(12).toString('base64'),
        createdAt,
      ],
    );
    insertedMessages.push({ id: messageId, createdAt: createdAt.getTime() });
  }
  // Thứ tự server phải trả: created_at tăng dần, trùng thì id tăng dần (so chuỗi, như MySQL so CHAR)
  insertedMessages.sort(
    (first, second) => first.createdAt - second.createdAt || (first.id < second.id ? -1 : 1),
  );
  return insertedMessages.map(insertedMessage => insertedMessage.id);
}

/** Gửi chat.history và trả tin server trả lời. */
async function requestHistory(webSocket, taskId, before) {
  const reply = nextMessage(webSocket);
  webSocket.send(JSON.stringify({ ...buildClientFrame('chat.history', taskId), ...(before && { before }) }));
  return reply;
}

test('Lịch sử: 60 tin chia 2 trang 50 + 10, cũ trước mới sau, không sót không lặp', { skip }, async () => {
  const leaderUser = await createTestUser({ role: 'LEADER', clearance: 3 });
  const staffUser = await createTestUser();
  const taskId = await createTestTask({ leaderUser, memberUsers: [staffUser] });
  const expectedIds = await insertTestMessages(taskId, staffUser.id, 60);
  const staffSocket = await connectAs(staffUser);
  await joinRoomAs(staffSocket, taskId);

  const firstPage = await requestHistory(staffSocket, taskId);
  assert.equal(firstPage.type, 'chat.history');
  assert.equal(firstPage.hasMore, true);
  assert.deepEqual(
    firstPage.messages.map(historyMessage => historyMessage.id),
    expectedIds.slice(10),
  ); // 50 tin mới nhất
  assert.equal(firstPage.messages[0].senderId, staffUser.id);
  assert.equal(firstPage.messages[0].senderName, 'Người thử chat');
  assert.equal(typeof firstPage.messages[0].ts, 'number');

  const secondPage = await requestHistory(staffSocket, taskId, firstPage.messages[0].id);
  assert.equal(secondPage.hasMore, false);
  assert.deepEqual(
    secondPage.messages.map(historyMessage => historyMessage.id),
    expectedIds.slice(0, 10),
  );
  staffSocket.close();
});

test(
  'Lịch sử: chưa join thì bị từ chối; mốc là tin của phòng khác thì INVALID_CURSOR',
  { skip },
  async () => {
    const leaderUser = await createTestUser({ role: 'LEADER', clearance: 3 });
    const staffUser = await createTestUser();
    const myTaskId = await createTestTask({ leaderUser, memberUsers: [staffUser] });
    const otherTaskId = await createTestTask({ leaderUser, memberUsers: [staffUser] });
    const [otherTaskMessageId] = await insertTestMessages(otherTaskId, staffUser.id, 1);
    const staffSocket = await connectAs(staffUser);

    assert.equal((await requestHistory(staffSocket, myTaskId)).code, 'NOT_IN_ROOM');
    await joinRoomAs(staffSocket, myTaskId);
    assert.equal((await requestHistory(staffSocket, myTaskId, otherTaskMessageId)).code, 'INVALID_CURSOR');

    const emptyPage = await requestHistory(staffSocket, myTaskId);
    assert.deepEqual(emptyPage, { type: 'chat.history', taskId: myTaskId, messages: [], hasMore: false });
    staffSocket.close();
  },
);

// ---------- GĐ6: nhịp tim, hàm xuất cho gói khác ----------

/** Chờ kết nối đóng; trả mã đóng. */
const waitForClose = webSocket =>
  new Promise(resolve => webSocket.once('close', closeCode => resolve(closeCode)));

test(
  'Nhịp tim: client không trả lời ping thì bị server cắt; client bình thường vẫn sống',
  { skip },
  async () => {
    const silentUser = await createTestUser();
    const { webSocket: silentSocket } = await openWebSocket((await requestTicket(silentUser)).body.ticket, {
      autoPong: false,
    });
    const normalSocket = await connectAs(await createTestUser());

    const silentCloseCode = await waitForClose(silentSocket); // sau khoảng 400 ms
    assert.equal(silentCloseCode, 1006); // 1006: bị cắt đột ngột, không có khung đóng (terminate)
    assert.equal(normalSocket.readyState, WebSocket.OPEN);
    normalSocket.close();
  },
);

test('Vô hiệu hóa tài khoản: identityHooks.disconnectUser đóng mọi tab với mã 4001', { skip }, async () => {
  const user = await createTestUser();
  const [firstTab, secondTab] = [await connectAs(user), await connectAs(user)];
  const closeCodes = Promise.all([waitForClose(firstTab), waitForClose(secondTab)]);

  await identityHooks.disconnectUser(user.id);

  assert.deepEqual(await closeCodes, [4001, 4001]);
});

test('M05 gọi broadcastToTask và notifyUser: tin tới đúng phòng và đúng người', { skip }, async () => {
  const leaderUser = await createTestUser({ role: 'LEADER', clearance: 3 });
  const staffUser = await createTestUser();
  const taskId = await createTestTask({ leaderUser, memberUsers: [staffUser] });
  const [leaderSocket, staffSocket] = [await connectAs(leaderUser), await connectAs(staffUser)];
  await joinRoomAs(staffSocket, taskId); // chỉ Nhân viên mở phòng

  const staffReceived = nextMessage(staffSocket);
  const leaderReceived = nextMessage(leaderSocket);
  await realtime.broadcastToTask(taskId, {
    type: 'task.updated',
    taskId,
    status: 'IN_PROGRESS',
    hasFeedback: false,
  });
  await realtime.notifyUser(leaderUser.id, { type: 'notify', kind: 'SUBMITTED', taskId });

  assert.equal((await staffReceived).type, 'task.updated');
  assert.deepEqual(await leaderReceived, { type: 'notify', kind: 'SUBMITTED', taskId }); // không nhận task.updated
  leaderSocket.close();
  staffSocket.close();
});

// ---------- GĐ7: dấu vân tay chat, khóa phòng, xóa chat ----------

/** Chờ tới khi nhận được tin có type cho trước (bỏ qua các tin khác tới trước nó). */
function waitForMessageOfType(webSocket, expectedType) {
  return new Promise(resolve => {
    const onMessage = rawData => {
      const message = JSON.parse(rawData.toString());
      if (message.type !== expectedType) return;
      webSocket.off('message', onMessage);
      resolve(message);
    };
    webSocket.on('message', onMessage);
  });
}

/** Gửi một tin chat và chờ server phát lại (tức là đã lưu xong). */
async function sendChatAndWait(webSocket, taskId) {
  const sentFrame = buildChatSend(taskId);
  const echo = waitForMessageOfType(webSocket, 'chat.message');
  webSocket.send(JSON.stringify(sentFrame));
  await echo;
  return sentFrame;
}

/** Cách tính chatDigest ĐỘC LẬP (node:crypto, không dùng code của server), đúng công thức mục 8. */
function independentChatDigest(messageRows) {
  const outerHash = createHash('sha256');
  for (const { ct, iv } of messageRows)
    outerHash.update(
      createHash('sha256')
        .update(ct + iv, 'utf8')
        .digest(),
    );
  return '0x' + outerHash.digest('hex');
}

/** Nhiệm vụ đã nộp bài (SUBMITTED), hai người đang ở trong phòng. */
async function createSubmittedTaskWithChat() {
  const leaderUser = await createTestUser({ role: 'LEADER', clearance: 3 });
  const staffUser = await createTestUser();
  const taskId = await createTestTask({ leaderUser, memberUsers: [staffUser], status: 'SUBMITTED' });
  const [leaderSocket, staffSocket] = [await connectAs(leaderUser), await connectAs(staffUser)];
  await joinRoomAs(leaderSocket, taskId);
  await joinRoomAs(staffSocket, taskId);
  return { leaderUser, staffUser, taskId, leaderSocket, staffSocket };
}

const countTaskMessages = async taskId =>
  Number((await query('SELECT COUNT(*) AS total FROM messages WHERE task_id = ?', [taskId]))[0].total);

// POST phải qua lớp chống CSRF (cookie csrf khớp header X-CSRF-Token), như giao diện thật vẫn gửi.
const TEST_CSRF_TOKEN = 'csrf-cua-test-ws-0123456789abcdefghijklmnopq';
const completeTask = async (leaderUser, taskId) =>
  request(httpServer)
    .post(`/api/v1/tasks/${taskId}/complete`)
    .set('Cookie', `${leaderUser.cookie}; csrf=${TEST_CSRF_TOKEN}`)
    .set('X-CSRF-Token', TEST_CSRF_TOKEN)
    .send(await signActionBody(leaderUser, taskId, 'complete', {})); // Lãnh đạo ký (A GĐ6)

test(
  'Nghiệm thu 4 và 5: Hoàn thành thì dấu vân tay khớp cách tính độc lập, ghi vào nhật ký, xóa sạch chat và báo chat.purged',
  { skip },
  async () => {
    const { leaderUser, taskId, leaderSocket, staffSocket } = await createSubmittedTaskWithChat();
    for (let index = 0; index < 3; index++) await sendChatAndWait(staffSocket, taskId);
    await sendChatAndWait(leaderSocket, taskId);

    // Tính dấu vân tay ĐỘC LẬP từ chat đang lưu, trước khi Lãnh đạo bấm Hoàn thành
    const storedRows = await query('SELECT ct, iv FROM messages WHERE task_id = ? ORDER BY created_at, id', [
      taskId,
    ]);
    const expectedDigest = independentChatDigest(storedRows);

    // Một bước: khóa phòng, tính dấu vân tay (computeChatDigest thật của M08), xóa chat (purgeChat
    // thật), đóng nhiệm vụ, ghi nhật ký.
    const purgedNotices = Promise.all([
      waitForMessageOfType(leaderSocket, 'chat.purged'),
      waitForMessageOfType(staffSocket, 'chat.purged'),
    ]);
    const completeResponse = await completeTask(leaderUser, taskId);
    assert.equal(completeResponse.status, 200);
    assert.equal(completeResponse.body.chatDigest, expectedDigest);
    assert.equal(completeResponse.body.chatCount, 4);

    assert.equal(await countTaskMessages(taskId), 0);
    assert.deepEqual(await purgedNotices, [
      { type: 'chat.purged', taskId },
      { type: 'chat.purged', taskId },
    ]);
    const [closedTask] = await query('SELECT status, chat_digest, chat_count FROM tasks WHERE id = ?', [
      taskId,
    ]);
    assert.deepEqual(closedTask, { status: 'COMPLETED', chat_digest: expectedDigest, chat_count: 4 });
    const [completeEvent] = await query(
      "SELECT actor_id, data_hash FROM task_events WHERE task_id = ? AND action = 'complete'",
      [taskId],
    );
    assert.deepEqual(completeEvent, { actor_id: leaderUser.id, data_hash: expectedDigest });

    // Đã bị đưa ra khỏi phòng: gửi tiếp là NOT_IN_ROOM
    const notInRoomReply = nextMessage(staffSocket);
    staffSocket.send(JSON.stringify(buildChatSend(taskId)));
    assert.equal((await notInRoomReply).code, 'NOT_IN_ROOM');
    leaderSocket.close();
    staffSocket.close();
  },
);

test(
  'Hoàn thành lỗi giữa chừng: chat còn nguyên, phòng MỞ LẠI ngay, nhiệm vụ chưa đóng',
  { skip },
  async () => {
    const { leaderUser, taskId, leaderSocket, staffSocket } = await createSubmittedTaskWithChat();
    await sendChatAndWait(staffSocket, taskId);

    // Giả lập lỗi đúng lúc xóa chat (ví dụ mất kết nối database): transaction phải rollback.
    const realPurgeChat = realtime.purgeChat;
    realtime.purgeChat = async () => {
      throw new Error('giả lập xóa chat thất bại');
    };
    try {
      assert.equal((await completeTask(leaderUser, taskId)).status, 500);
    } finally {
      realtime.purgeChat = realPurgeChat;
    }

    assert.equal(await countTaskMessages(taskId), 1);
    const [taskRow] = await query('SELECT status FROM tasks WHERE id = ?', [taskId]);
    assert.equal(taskRow.status, 'SUBMITTED');
    // Phòng không còn khóa: chat tiếp được ngay, không phải chờ 2 phút phòng tự mở
    await sendChatAndWait(staffSocket, taskId);
    leaderSocket.close();
    staffSocket.close();
  },
);

test('Xóa chat: transaction rollback thì chat còn nguyên và KHÔNG phát chat.purged', { skip }, async () => {
  const { taskId, leaderSocket, staffSocket } = await createSubmittedTaskWithChat();
  await sendChatAndWait(staffSocket, taskId);
  const staffInbox = collectMessagesFor(staffSocket, 300);

  await assert.rejects(
    withTransaction(async connection => {
      await purgeChat(connection, taskId);
      throw new Error('giả lập đóng nhiệm vụ thất bại giữa chừng');
    }),
  );

  assert.equal(await countTaskMessages(taskId), 1);
  assert.deepEqual(await staffInbox, []);
  leaderSocket.close();
  staffSocket.close();
});
