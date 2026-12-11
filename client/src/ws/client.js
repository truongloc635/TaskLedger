// WebSocket phía trình duyệt (M07-R08, mục 9 tài liệu thiết kế).
//
//   - Vé MỚI cho mỗi lần nối: vé chỉ sống 30 giây và dùng một lần (M08-R01). Nối lại bằng vé cũ là
//     bị từ chối, nên lần nào cũng xin GET /ws-ticket trước.
//   - Mất kết nối thì nối lại sau 1, 2, 4, 8, 16 giây..., tối đa 30 giây. Chờ tăng dần để khi server
//     khởi động lại, hàng trăm trình duyệt không cùng dội vào một lúc.
//   - Đóng với mã 4001 (phiên đã kết thúc: đăng xuất, đổi mật khẩu, bị khóa): KHÔNG nối lại.
//   - Tin gửi lúc đang mất kết nối được xếp hàng, nối lại xong thì gửi; phòng đang mở được vào lại.
//   - Mọi frame gửi đi kiểm bằng clientFrameSchema, mọi tin nhận về kiểm bằng serverMessageSchema
//     (shared/src/wsSchemas.js, dùng chung với server): sai định dạng thì không gửi, không xử lý.
import { clientFrameSchema, serverMessageSchema } from '@taskledger/shared';
import { newNonce } from '../crypto/index.js';

export const SESSION_ENDED_CLOSE_CODE = 4001;
export const RECONNECT_DELAYS_MS = [1000, 2000, 4000, 8000, 16000, 30000];
const MAX_QUEUED_FRAMES = 100; // mất mạng lâu thì không giữ vô hạn trong bộ nhớ

/** Thời gian chờ trước lần nối lại thứ attemptNumber (đếm từ 0). */
export const reconnectDelayMs = attemptNumber =>
  RECONNECT_DELAYS_MS[Math.min(attemptNumber, RECONNECT_DELAYS_MS.length - 1)];

/** Địa chỉ WebSocket cùng origin với trang: https thì wss (Vite chuyển /ws sang server 8443). */
export function defaultWebSocketUrl(ticket) {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/ws?ticket=${encodeURIComponent(ticket)}`;
}

/**
 * Tạo một kết nối WebSocket tự nối lại.
 * @param {{
 *   fetchTicket: () => Promise<string>,
 *   buildUrl?: (ticket: string) => string,
 *   WebSocketClass?: typeof WebSocket,                       // test thay bằng lớp giả
 *   schedule?: (callback: () => void, delayMs: number) => any,
 *   cancelSchedule?: (handle: any) => void,
 *   onStatusChange?: (status: 'connecting'|'open'|'waiting'|'ended'|'stopped') => void,
 *   onSessionEnded?: () => void,
 * }} options
 */
export function createWsClient({
  fetchTicket,
  buildUrl = defaultWebSocketUrl,
  WebSocketClass = globalThis.WebSocket,
  schedule = (callback, delayMs) => setTimeout(callback, delayMs),
  cancelSchedule = handle => clearTimeout(handle),
  onStatusChange = () => {},
  onSessionEnded = () => {},
}) {
  let socket = null;
  let failedAttempts = 0;
  let reconnectHandle = null;
  let isStopped = true;
  const queuedFrames = [];
  const joinedTaskIds = new Set();
  const listeners = new Set();

  const setStatus = status => onStatusChange(status);

  const scheduleReconnect = () => {
    if (isStopped) return;
    setStatus('waiting');
    reconnectHandle = schedule(connect, reconnectDelayMs(failedAttempts));
    failedAttempts += 1;
  };

  async function connect() {
    reconnectHandle = null;
    if (isStopped) return;
    setStatus('connecting');
    let ticket;
    try {
      ticket = await fetchTicket();
    } catch {
      // Không xin được vé (mạng, server tắt). Hết phiên thì lớp API đã tự đưa về trang đăng nhập.
      return scheduleReconnect();
    }
    if (isStopped) return;

    const currentSocket = new WebSocketClass(buildUrl(ticket));
    socket = currentSocket;

    currentSocket.onopen = () => {
      failedAttempts = 0;
      setStatus('open');
      // Phòng đang mở trước khi mất kết nối: vào lại, rồi mới gửi các tin đang xếp hàng.
      for (const taskId of joinedTaskIds) currentSocket.send(JSON.stringify(buildFrame('room.join', taskId)));
      while (queuedFrames.length) currentSocket.send(queuedFrames.shift());
    };

    currentSocket.onmessage = event => {
      let parsedMessage;
      try {
        parsedMessage = serverMessageSchema.safeParse(JSON.parse(event.data));
      } catch {
        return; // không phải JSON: bỏ qua
      }
      if (!parsedMessage.success) return; // sai định dạng: không đưa vào giao diện
      for (const listener of listeners) listener(parsedMessage.data);
    };

    currentSocket.onclose = closeEvent => {
      if (socket !== currentSocket) return; // socket cũ đã bị thay
      socket = null;
      if (closeEvent.code === SESSION_ENDED_CLOSE_CODE) {
        isStopped = true;
        queuedFrames.length = 0;
        setStatus('ended');
        onSessionEnded();
        return;
      }
      scheduleReconnect();
    };

    // Lỗi luôn đi kèm sự kiện close ngay sau đó: xử lý nối lại ở onclose, đây không làm gì thêm.
    currentSocket.onerror = () => {};
  }

  /** Dựng frame đủ trường chung (mục 9.2): v, id, ts, nonce, taskId. */
  function buildFrame(type, taskId, extraFields = {}) {
    return { v: 1, type, id: crypto.randomUUID(), ts: Date.now(), nonce: newNonce(), taskId, ...extraFields };
  }

  /**
   * Gửi một frame. Kiểm schema trước: frame sai là lỗi lập trình, ném ra ngay chứ không gửi đi.
   * Chưa kết nối thì xếp hàng.
   * @returns {object} frame đã gửi (id dùng để khớp tin nhắn của chính mình)
   */
  function send(type, taskId, extraFields = {}) {
    const frame = buildFrame(type, taskId, extraFields);
    const checked = clientFrameSchema.safeParse(frame);
    if (!checked.success) throw new Error(`Frame ${type} không hợp lệ: ${checked.error.issues[0]?.message}`);
    const frameText = JSON.stringify(frame);
    if (socket && socket.readyState === 1) socket.send(frameText);
    else if (queuedFrames.length < MAX_QUEUED_FRAMES) queuedFrames.push(frameText);
    return frame;
  }

  return {
    start() {
      if (!isStopped) return;
      isStopped = false;
      failedAttempts = 0;
      connect();
    },
    /** Đóng hẳn (đăng xuất, rời ứng dụng). Không nối lại. */
    stop() {
      isStopped = true;
      if (reconnectHandle) cancelSchedule(reconnectHandle);
      reconnectHandle = null;
      queuedFrames.length = 0;
      joinedTaskIds.clear();
      const closingSocket = socket;
      socket = null;
      closingSocket?.close(1000);
      setStatus('stopped');
    },
    send,
    joinRoom(taskId) {
      joinedTaskIds.add(taskId);
      // Chưa kết nối thì không xếp hàng: onopen tự vào lại mọi phòng trong joinedTaskIds (tránh vào 2 lần).
      if (!socket || socket.readyState !== 1) return null;
      return send('room.join', taskId);
    },
    leaveRoom(taskId) {
      joinedTaskIds.delete(taskId);
      return send('room.leave', taskId);
    },
    /** Đăng ký nhận tin; trả hàm hủy đăng ký. */
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
