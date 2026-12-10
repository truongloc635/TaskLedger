// Test phòng chat (M08-R05) bằng kết nối giả: không cần MySQL hay mạng.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { joinRoom, leaveRoom, leaveAllRooms, isInRoom, broadcastToRoom } from '../src/ws/rooms.js';

/** Kết nối giả: chỉ ghi lại các tin được gửi. */
const createFakeSocket = () => ({
  OPEN: 1,
  readyState: 1,
  sentMessages: [],
  send(text) {
    this.sentMessages.push(JSON.parse(text));
  },
});

test('Phát trong phòng chỉ tới kết nối đã join phòng đó', () => {
  const [inRoomSocket, otherRoomSocket] = [createFakeSocket(), createFakeSocket()];
  joinRoom('task-a', inRoomSocket);
  joinRoom('task-b', otherRoomSocket);

  broadcastToRoom('task-a', { type: 'chat.message' });

  assert.equal(inRoomSocket.sentMessages.length, 1);
  assert.equal(otherRoomSocket.sentMessages.length, 0);
  leaveAllRooms(inRoomSocket);
  leaveAllRooms(otherRoomSocket);
});

test('Rời phòng và đóng kết nối thì không còn nhận tin', () => {
  const webSocket = createFakeSocket();
  joinRoom('task-a', webSocket);
  joinRoom('task-b', webSocket);

  leaveRoom('task-a', webSocket);
  assert.equal(isInRoom('task-a', webSocket), false);
  assert.equal(isInRoom('task-b', webSocket), true);

  leaveAllRooms(webSocket); // như lúc kết nối đóng
  broadcastToRoom('task-b', { type: 'chat.message' });
  assert.equal(webSocket.sentMessages.length, 0);
});

test('Kết nối đã đóng thì bỏ qua, không làm hỏng việc gửi cho người khác', () => {
  const [closedSocket, openSocket] = [{ ...createFakeSocket(), readyState: 3 }, createFakeSocket()];
  closedSocket.send = () => assert.fail('không được gửi vào kết nối đã đóng');
  joinRoom('task-c', closedSocket);
  joinRoom('task-c', openSocket);

  broadcastToRoom('task-c', { type: 'chat.message' });

  assert.equal(openSocket.sentMessages.length, 1);
  leaveAllRooms(closedSocket);
  leaveAllRooms(openSocket);
});
