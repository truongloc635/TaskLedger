// Test M07 GĐ4: WebSocket client (R08) với lớp WebSocket giả và bộ hẹn giờ giả.
import { describe, test, expect, beforeEach } from 'vitest';
import { createWsClient, reconnectDelayMs, SESSION_ENDED_CLOSE_CODE } from '../../src/ws/client.js';

const TASK_ID = '0b7f6a4e-2c1d-4e8a-9f3b-5a6c7d8e9f01';

/** WebSocket giả: ghi lại url, frame đã gửi; test tự gọi open(), receive(), drop(). */
class FakeWebSocket {
  static instances = [];
  constructor(url) {
    this.url = url;
    this.readyState = 0;
    this.sentFrames = [];
    FakeWebSocket.instances.push(this);
  }
  send(text) {
    this.sentFrames.push(JSON.parse(text));
  }
  close(code = 1000) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  receive(message) {
    this.onmessage?.({ data: typeof message === 'string' ? message : JSON.stringify(message) });
  }
  drop(code = 1006) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

const flushPromises = () => new Promise(resolve => setTimeout(resolve, 0));

function createTestClient(overrides = {}) {
  const scheduledCalls = [];
  let ticketNumber = 0;
  const statuses = [];
  let sessionEndedCount = 0;
  const client = createWsClient({
    fetchTicket: async () => `ticket-${++ticketNumber}`,
    buildUrl: ticket => `wss://test/ws?ticket=${ticket}`,
    WebSocketClass: FakeWebSocket,
    schedule: (callback, delayMs) => {
      scheduledCalls.push({ callback, delayMs });
      return scheduledCalls.length;
    },
    cancelSchedule: () => {},
    onStatusChange: status => statuses.push(status),
    onSessionEnded: () => (sessionEndedCount += 1),
    ...overrides,
  });
  return { client, scheduledCalls, statuses, sessionEndedCount: () => sessionEndedCount };
}

beforeEach(() => {
  FakeWebSocket.instances = [];
});

describe('WebSocket client (R08)', () => {
  test('chờ nối lại 1, 2, 4, 8, 16 giây rồi giữ ở 30 giây', () => {
    expect([0, 1, 2, 3, 4, 5, 9].map(reconnectDelayMs)).toEqual([
      1000, 2000, 4000, 8000, 16000, 30000, 30000,
    ]);
  });

  test('xin vé MỚI cho mỗi lần nối lại, và độ chờ tăng dần', async () => {
    const { client, scheduledCalls } = createTestClient();
    client.start();
    await flushPromises();
    expect(FakeWebSocket.instances[0].url).toBe('wss://test/ws?ticket=ticket-1');

    FakeWebSocket.instances[0].drop();
    expect(scheduledCalls[0].delayMs).toBe(1000);
    scheduledCalls[0].callback();
    await flushPromises();
    expect(FakeWebSocket.instances[1].url).toBe('wss://test/ws?ticket=ticket-2');

    FakeWebSocket.instances[1].drop(); // chưa mở được lần nào: chờ lâu hơn
    expect(scheduledCalls[1].delayMs).toBe(2000);
  });

  test('mở được thì đặt lại độ chờ về 1 giây', async () => {
    const { client, scheduledCalls } = createTestClient();
    client.start();
    await flushPromises();
    FakeWebSocket.instances[0].drop();
    scheduledCalls[0].callback();
    await flushPromises();
    FakeWebSocket.instances[1].open();
    FakeWebSocket.instances[1].drop();
    expect(scheduledCalls[1].delayMs).toBe(1000);
  });

  test('mã 4001 (phiên kết thúc): không nối lại, báo cho lớp phiên', async () => {
    const { client, scheduledCalls, statuses, sessionEndedCount } = createTestClient();
    client.start();
    await flushPromises();
    FakeWebSocket.instances[0].open();
    FakeWebSocket.instances[0].drop(SESSION_ENDED_CLOSE_CODE);
    expect(scheduledCalls).toEqual([]);
    expect(sessionEndedCount()).toBe(1);
    expect(statuses.at(-1)).toBe('ended');
  });

  test('tin gửi lúc mất kết nối được xếp hàng; nối lại thì vào lại phòng TRƯỚC rồi mới gửi', async () => {
    const { client, scheduledCalls } = createTestClient();
    client.start();
    await flushPromises();
    const firstSocket = FakeWebSocket.instances[0];
    firstSocket.open();
    client.joinRoom(TASK_ID);
    expect(firstSocket.sentFrames.map(frame => frame.type)).toEqual(['room.join']);

    firstSocket.drop();
    client.send('chat.typing', TASK_ID);
    expect(firstSocket.sentFrames).toHaveLength(1); // không gửi vào socket đã đóng

    scheduledCalls[0].callback(); // tới giờ nối lại
    await flushPromises();
    const secondSocket = FakeWebSocket.instances[1];
    secondSocket.open();
    expect(secondSocket.sentFrames.map(frame => frame.type)).toEqual(['room.join', 'chat.typing']);
  });

  test('frame gửi đi có đủ v, id, ts, nonce và qua được schema; frame sai thì ném lỗi, không gửi', async () => {
    const { client } = createTestClient();
    client.start();
    await flushPromises();
    const socket = FakeWebSocket.instances[0];
    socket.open();
    const frame = client.send('chat.typing', TASK_ID);
    expect(frame).toMatchObject({ v: 1, type: 'chat.typing', taskId: TASK_ID });
    expect(frame.nonce).toMatch(/^[A-Za-z0-9+/]{22}==$/);
    expect(() => client.send('chat.typing', 'khong-phai-uuid')).toThrow();
    expect(() => client.send('admin.broadcast', TASK_ID)).toThrow();
    expect(socket.sentFrames).toHaveLength(1);
  });

  test('tin nhận sai định dạng hoặc không phải JSON thì bỏ qua; tin đúng thì chuyển cho listener', async () => {
    const { client } = createTestClient();
    const received = [];
    client.subscribe(message => received.push(message));
    client.start();
    await flushPromises();
    const socket = FakeWebSocket.instances[0];
    socket.open();
    socket.receive('không phải json');
    socket.receive({ type: 'task.updated', taskId: TASK_ID }); // thiếu status, hasFeedback
    socket.receive({ type: 'task.updated', taskId: TASK_ID, status: 'IN_PROGRESS', hasFeedback: false });
    expect(received).toEqual([
      { type: 'task.updated', taskId: TASK_ID, status: 'IN_PROGRESS', hasFeedback: false },
    ]);
  });

  test('stop(): đóng hẳn, không nối lại', async () => {
    const { client, scheduledCalls } = createTestClient();
    client.start();
    await flushPromises();
    FakeWebSocket.instances[0].open();
    client.stop();
    expect(scheduledCalls).toEqual([]);
  });
});
