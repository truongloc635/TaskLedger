// Khung chat của một nhiệm vụ (M07-R09, SC08 bên phải).
//
//   - Vào phòng bằng room.join, rồi xin chat.history (50 tin mới nhất, nút "Tải tin cũ hơn").
//   - Mỗi tin giải mã bằng khóa nhiệm vụ, AAD gắn taskId, senderId, ts, nonce. Không giải được (bị sửa,
//     mạo danh) thì hiện "Tin không giải mã được", không bao giờ hiện bản mã hay đoán nội dung.
//   - Hiển thị VĂN BẢN THUẦN: React tự thoát ký tự HTML, "<img onerror>" chỉ hiện ra như chữ.
//     Chỉ khi server ở chế độ VULNERABLE và DEMO_MODE mới dùng VulnerableMessage (trình diễn XSS).
//   - Sau giải mã, scanXss thấy mẫu nguy hiểm thì gắn nhãn cảnh báo và gửi security.report (chỉ id tin,
//     không gửi nội dung) để Quản trị viên biết (M09-R10).
import { useEffect, useRef, useState } from 'react';
import { useWs, useWsMessages } from '../ws/WsProvider.jsx';
import { useServerStatus } from '../serverStatus.jsx';
import { scanXss } from '../crypto/index.js';
import { CHAT_MAX_LENGTH, decryptChatMessage, sendChatText } from '../tasks/chatCrypto.js';
import { VulnerableMessage } from './VulnerableMessage.jsx';
import { formatDateTime } from '../labels.js';

// Lỗi phòng chat nên báo cho người dùng; các lỗi khác (UNSUPPORTED khi chưa có M09...) bỏ qua.
const ROOM_ERROR_CODES = [
  'ROOM_NOT_FOUND',
  'TASK_CLOSED',
  'NOT_IN_ROOM',
  'ROOM_LOCKED',
  'DUPLICATE_MESSAGE',
  'INTERNAL',
];

/** Gộp tin mới vào danh sách: bỏ trùng theo id (nối lại có thể nhận lại tin), xếp theo thời gian. */
function mergeMessages(currentMessages, incomingMessages) {
  const messagesById = new Map(currentMessages.map(message => [message.id, message]));
  for (const message of incomingMessages) messagesById.set(message.id, message);
  return [...messagesById.values()].sort(
    (first, second) => first.ts - second.ts || (first.id < second.id ? -1 : 1),
  );
}

export function TaskChat({ task, taskKey, myUserId, isClosed, chatDigest }) {
  const { wsClient, wsStatus } = useWs();
  const { securityMode, demoMode } = useServerStatus();
  const [messages, setMessages] = useState([]);
  const [members, setMembers] = useState([]);
  const [hasMore, setHasMore] = useState(false);
  const [draft, setDraft] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [isPurged, setIsPurged] = useState(false);
  const messageBoxRef = useRef(null);
  const reportedMessageIds = useRef(new Set());
  const isVulnerableDemo = securityMode === 'VULNERABLE' && demoMode;

  // Vào phòng khi mở màn hình, rời phòng khi rời màn hình. Nối lại thì ws client tự vào lại.
  useEffect(() => {
    if (!wsClient || isClosed) return undefined;
    wsClient.joinRoom(task.id);
    return () => {
      try {
        wsClient.leaveRoom(task.id);
      } catch {
        // Đang mất kết nối: không cần báo rời phòng, server tự bỏ khi kết nối đóng.
      }
    };
  }, [wsClient, task.id, isClosed]);

  /** Giải mã một lô tin; isLive: tin vừa tới (chat.message) thì mới gửi security.report. */
  const decryptBatch = async (rawMessages, isLive) =>
    Promise.all(
      rawMessages.map(async rawMessage => {
        const text = await decryptChatMessage(taskKey, { ...rawMessage, taskId: task.id });
        const xssScan = text === null ? { isSuspicious: false } : scanXss(text);
        if (xssScan.isSuspicious && isLive && !reportedMessageIds.current.has(rawMessage.id)) {
          reportedMessageIds.current.add(rawMessage.id);
          wsClient?.send('security.report', task.id, { kind: 'XSS_PATTERN', messageId: rawMessage.id });
        }
        return { ...rawMessage, text, isXss: xssScan.isSuspicious };
      }),
    );

  useWsMessages(async message => {
    if (message.type === 'error') {
      if (ROOM_ERROR_CODES.includes(message.code)) setErrorMessage(message.message);
      return;
    }
    if (message.taskId !== task.id) return;
    if (message.type === 'room.joined') {
      setMembers(message.members);
      setErrorMessage('');
      wsClient.send('chat.history', task.id); // trang mới nhất; nối lại thì gộp, bỏ trùng
    } else if (message.type === 'chat.history') {
      const decrypted = await decryptBatch(message.messages, false);
      setMessages(current => mergeMessages(current, decrypted));
      setHasMore(message.hasMore);
    } else if (message.type === 'chat.message') {
      const [decrypted] = await decryptBatch([message], true);
      setMessages(current => mergeMessages(current, [decrypted]));
    } else if (message.type === 'chat.purged') {
      setMessages([]);
      setIsPurged(true);
    }
  });

  // Tin mới thì cuộn xuống cuối khung.
  useEffect(() => {
    if (messageBoxRef.current) messageBoxRef.current.scrollTop = messageBoxRef.current.scrollHeight;
  }, [messages.length]);

  const sendMessage = async () => {
    const text = draft.trim();
    if (!text || text.length > CHAT_MAX_LENGTH || !wsClient) return;
    setDraft('');
    try {
      await sendChatText(wsClient, taskKey, task.id, myUserId, text);
    } catch {
      setErrorMessage('Không gửi được tin nhắn.');
    }
  };

  const loadOlder = () => {
    if (messages.length) wsClient.send('chat.history', task.id, { before: messages[0].id });
  };

  if (isClosed || isPurged) {
    return (
      <div className="card">
        <h3>Chat nhiệm vụ</h3>
        <div className="note bad">Cuộc chat đã bị xóa vĩnh viễn khi nhiệm vụ kết thúc.</div>
        {chatDigest && (
          <p className="small" style={{ marginTop: 10 }}>
            Dấu vân tay chatDigest trên blockchain:
            <br />
            <span className="mono muted" style={{ wordBreak: 'break-all' }}>
              {chatDigest}
            </span>
          </p>
        )}
      </div>
    );
  }

  const nameOf = senderId => members.find(member => member.id === senderId)?.name;

  return (
    <div className="card chat">
      <div className="ch">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <h3 style={{ margin: 0 }}>Chat nhiệm vụ</h3>
          <span className="pill" style={{ background: 'var(--ok-soft)', color: 'var(--ok)' }}>
            Mã hóa đầu-cuối
          </span>
        </div>
        <div className="small muted">{members.map(member => member.name).join(', ')}</div>
        {wsStatus !== 'open' && (
          <div className="small muted" role="status">
            Đang kết nối lại…
          </div>
        )}
      </div>

      <div className="msgs" ref={messageBoxRef} aria-live="polite">
        {hasMore && (
          <button type="button" className="btn ghost sm" onClick={loadOlder} style={{ alignSelf: 'center' }}>
            Tải tin cũ hơn
          </button>
        )}
        {messages.length === 0 && <p className="muted small">Chưa có tin nhắn.</p>}
        {messages.map(message => {
          const isMine = message.senderId === myUserId;
          return (
            <div key={message.id} className={'msg' + (isMine ? ' me' : '')}>
              {!isMine && (
                <div className="by">
                  {message.senderName ?? nameOf(message.senderId) ?? 'Thành viên'}
                  {message.senderId === task.leaderId ? ' · Lãnh đạo' : ''}
                </div>
              )}
              {message.text === null ? (
                <i className="muted">Tin không giải mã được (có thể đã bị sửa).</i>
              ) : isVulnerableDemo ? (
                <VulnerableMessage text={message.text} />
              ) : (
                message.text
              )}
              {message.isXss &&
                (isVulnerableDemo ? (
                  <div className="xss run">
                    Mô phỏng chế độ dễ bị tấn công: đoạn script trong tin này đã chạy trên trình duyệt của mọi
                    người đang mở chat.
                  </div>
                ) : (
                  <div className="xss">
                    Phát hiện mẫu nguy hiểm. Đã hiển thị dạng văn bản thuần và báo Quản trị viên.
                  </div>
                ))}
              <div className="at">{formatDateTime(message.ts)}</div>
            </div>
          );
        })}
      </div>

      {errorMessage && (
        <div className="note bad small" role="alert" style={{ margin: '0 12px 8px' }}>
          {errorMessage}
        </div>
      )}
      <div className="compose">
        <textarea
          value={draft}
          onChange={event => setDraft(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              sendMessage();
            }
          }}
          placeholder="Nhập tin nhắn…"
          aria-label="Tin nhắn"
        />
        <button
          className="btn"
          onClick={sendMessage}
          disabled={!draft.trim() || draft.length > CHAT_MAX_LENGTH || wsStatus !== 'open'}
        >
          Gửi
        </button>
      </div>
      <div className="small muted" style={{ padding: '0 12px 8px' }}>
        {draft.length > CHAT_MAX_LENGTH - 200
          ? `${draft.length}/${CHAT_MAX_LENGTH} ký tự`
          : 'Enter để gửi, Shift+Enter để xuống dòng.'}
      </div>
    </div>
  );
}
