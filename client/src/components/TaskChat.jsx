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
import { Icon } from './Icon.jsx';
import { Notice } from './Notice.jsx';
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
      <aside className="panel-card flex flex-col gap-md p-lg">
        <h2 className="font-title text-title-sm text-on-surface">Chat nhiệm vụ</h2>
        <Notice tone="bad" icon="delete_forever">
          Cuộc chat đã bị xóa vĩnh viễn khi nhiệm vụ kết thúc.
        </Notice>
        {chatDigest && (
          <div className="flex flex-col gap-xs">
            <span className="font-label text-label-md text-on-surface-secondary">
              Dấu vân tay chatDigest trong nhật ký:
            </span>
            <code className="break-all rounded-sm bg-surface-subtle p-sm font-mono text-mono-sm text-on-surface">
              {chatDigest}
            </code>
          </div>
        )}
      </aside>
    );
  }

  const nameOf = senderId => members.find(member => member.id === senderId)?.name;

  return (
    <aside className="panel-card flex flex-col overflow-hidden">
      <header className="flex flex-col gap-xs border-b border-outline px-lg py-md">
        <div className="flex items-center justify-between gap-sm">
          <h2 className="flex items-center gap-sm font-title text-title-sm text-on-surface">
            <Icon name="forum" className="text-headline-md text-primary" />
            Chat nhiệm vụ
          </h2>
          <span className="inline-flex items-center gap-xs rounded-full border border-emerald-border bg-emerald-surface px-sm py-xs font-label text-label-sm text-emerald-dark">
            <Icon name="encrypted" className="text-label-md" />
            Mã hóa đầu-cuối
          </span>
        </div>
        <p className="truncate font-label text-label-md text-on-surface-secondary">
          {members.map(member => member.name).join(', ')}
        </p>
        {wsStatus !== 'open' && (
          <p className="font-label text-label-md text-amber-dark" role="status">
            Đang kết nối lại…
          </p>
        )}
      </header>

      <div
        className="flex h-[26rem] flex-col gap-md overflow-y-auto bg-surface-canvas p-lg"
        ref={messageBoxRef}
        aria-live="polite"
      >
        {hasMore && (
          <button
            type="button"
            className="mx-auto rounded-full border border-outline bg-surface px-md py-xs font-label text-label-sm text-on-surface-secondary hover:text-on-surface"
            onClick={loadOlder}
          >
            Tải tin cũ hơn
          </button>
        )}
        {messages.length === 0 && <p className="m-auto field-hint">Chưa có tin nhắn.</p>}
        {messages.map(message => {
          const isMine = message.senderId === myUserId;
          const senderName = message.senderName ?? nameOf(message.senderId) ?? 'Thành viên';
          return (
            <div
              key={message.id}
              className={`flex max-w-[85%] flex-col gap-xs ${isMine ? 'items-end self-end' : 'items-start'}`}
            >
              {!isMine && (
                <span className="font-label text-label-sm text-on-surface-secondary">
                  {senderName}
                  {message.senderId === task.leaderId ? ' · Lãnh đạo' : ''}
                </span>
              )}
              <div
                className={`whitespace-pre-wrap break-words rounded-md p-md font-body text-body-sm ${
                  isMine ? 'bg-primary text-on-primary' : 'border border-outline bg-surface text-on-surface'
                }`}
              >
                {message.text === null ? (
                  <i className="opacity-80">Tin không giải mã được (có thể đã bị sửa).</i>
                ) : isVulnerableDemo ? (
                  <VulnerableMessage text={message.text} />
                ) : (
                  message.text
                )}
              </div>
              {message.isXss &&
                (isVulnerableDemo ? (
                  <Notice tone="bad" icon="bug_report">
                    Mô phỏng chế độ dễ bị tấn công: đoạn script trong tin này đã chạy trên trình duyệt của mọi
                    người đang mở chat.
                  </Notice>
                ) : (
                  <Notice tone="warn" icon="shield">
                    Phát hiện mẫu nguy hiểm. Đã hiển thị dạng văn bản thuần và báo Quản trị viên.
                  </Notice>
                ))}
              <span className="font-label text-label-sm tabular-nums text-on-surface-muted">
                {formatDateTime(message.ts)}
              </span>
            </div>
          );
        })}
      </div>

      {errorMessage && (
        <div className="px-lg pt-md">
          <Notice tone="bad">{errorMessage}</Notice>
        </div>
      )}
      <div className="flex flex-col gap-xs border-t border-outline p-md">
        <div className="flex items-end gap-sm">
          <textarea
            className="textarea-field max-h-32 min-h-[44px] resize-none py-sm"
            rows={1}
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
            className="btn-primary shrink-0"
            onClick={sendMessage}
            disabled={!draft.trim() || draft.length > CHAT_MAX_LENGTH || wsStatus !== 'open'}
          >
            <Icon name="send" className="text-body-md" />
            Gửi
          </button>
        </div>
        <p className="font-label text-label-sm text-on-surface-secondary">
          {draft.length > CHAT_MAX_LENGTH - 200
            ? `${draft.length}/${CHAT_MAX_LENGTH} ký tự`
            : 'Enter để gửi, Shift+Enter để xuống dòng.'}
        </p>
      </div>
    </aside>
  );
}
