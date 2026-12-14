// Test nhịp tim (M08-R07) và các hàm xuất cho gói khác (M08-R08) bằng kết nối giả, đồng hồ giả:
// không cần MySQL, không phải chờ 30 giây thật.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { startHeartbeat, PING_INTERVAL_MS, PONG_TIMEOUT_MS } from '../src/task/present/ws/heartbeat.js';
import {
  openConnections,
  notifyUser,
  disconnectUser,
  broadcastToAdmins,
} from '../src/task/infra/realtime/connections.js';

/** Kết nối giả: ghi lại ping, tin đã gửi, lệnh đóng. */
function createFakeSocket(ctx = {}) {
  const fakeSocket = new EventEmitter();
  Object.assign(fakeSocket, {
    ctx,
    OPEN: 1,
    readyState: 1,
    pingCount: 0,
    sentMessages: [],
    closeCode: null,
    wasTerminated: false,
    ping() {
      this.pingCount++;
    },
    send(text) {
      this.sentMessages.push(JSON.parse(text));
    },
    close(closeCode) {
      this.closeCode = closeCode;
    },
    terminate() {
      this.wasTerminated = true;
      this.emit('close');
    },
  });
  return fakeSocket;
}

test('Nhịp tim: 30 giây gửi ping, có pong thì kết nối sống tiếp', t => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const fakeSocket = createFakeSocket();
  startHeartbeat(fakeSocket);

  t.mock.timers.tick(PING_INTERVAL_MS);
  assert.equal(fakeSocket.pingCount, 1);
  fakeSocket.emit('pong');
  t.mock.timers.tick(PONG_TIMEOUT_MS);
  assert.equal(fakeSocket.wasTerminated, false);

  t.mock.timers.tick(PING_INTERVAL_MS);
  assert.equal(fakeSocket.pingCount, 2);
  fakeSocket.emit('close'); // dọn bộ hẹn giờ
});

test('Nhịp tim: 10 giây không có pong thì hủy kết nối', t => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const fakeSocket = createFakeSocket();
  startHeartbeat(fakeSocket);

  t.mock.timers.tick(PING_INTERVAL_MS);
  t.mock.timers.tick(PONG_TIMEOUT_MS - 1);
  assert.equal(fakeSocket.wasTerminated, false);
  t.mock.timers.tick(1);
  assert.equal(fakeSocket.wasTerminated, true);
});

test('Nhịp tim: kết nối đóng thì dừng hẳn, không ping vào kết nối đã chết', t => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const fakeSocket = createFakeSocket();
  startHeartbeat(fakeSocket);
  fakeSocket.emit('close');

  t.mock.timers.tick(PING_INTERVAL_MS * 3);
  assert.equal(fakeSocket.pingCount, 0);
});

test('notifyUser gửi tới mọi tab của đúng người; disconnectUser đóng mọi tab với mã 4001', t => {
  const [firstTab, secondTab, otherUserSocket] = [
    createFakeSocket({ userId: 'user-a', role: 'STAFF' }),
    createFakeSocket({ userId: 'user-a', role: 'STAFF' }),
    createFakeSocket({ userId: 'user-b', role: 'STAFF' }),
  ];
  for (const fakeSocket of [firstTab, secondTab, otherUserSocket]) openConnections.add(fakeSocket);
  t.after(() => openConnections.clear());

  notifyUser('user-a', { type: 'notify', kind: 'OVERDUE', taskId: 'task-1' });
  assert.equal(firstTab.sentMessages.length, 1);
  assert.equal(secondTab.sentMessages.length, 1);
  assert.equal(otherUserSocket.sentMessages.length, 0);

  disconnectUser('user-a');
  assert.deepEqual([firstTab.closeCode, secondTab.closeCode, otherUserSocket.closeCode], [4001, 4001, null]);
});

test('broadcastToAdmins chỉ tới kết nối của Quản trị viên', t => {
  const [adminSocket, leaderSocket] = [
    createFakeSocket({ userId: 'admin-1', role: 'ADMIN' }),
    createFakeSocket({ userId: 'leader-1', role: 'LEADER' }),
  ];
  openConnections.add(adminSocket);
  openConnections.add(leaderSocket);
  t.after(() => openConnections.clear());

  broadcastToAdmins({ type: 'security.stats', connections: 2, msgPerSec: 0, rssMb: 50 });

  assert.equal(adminSocket.sentMessages.length, 1);
  assert.equal(leaderSocket.sentMessages.length, 0);
});
