// Schema các loại tin WebSocket (gói M08-R04, mục 9.2 và 9.3). DÙNG CHUNG cho:
//   - server (M08): kiểm tra mọi frame client gửi lên;
//   - giao diện (M07): tạo frame đúng định dạng, kiểm tra tin server gửi xuống;
//   - script tấn công (M10): biết frame hợp lệ trông thế nào để cố tình làm sai.
// Một nơi định nghĩa thì server và client không thể lệch nhau.
//
// File này chạy được cả trong trình duyệt: không dùng Buffer hay module nào riêng của Node.
//
// .strict(): frame có trường lạ là từ chối. Không âm thầm bỏ qua, để không ai nhét thêm trường
// mong server ghi theo.
import { z } from 'zod';
import { UUID_V4 } from './constants.js';

// ---------- Giới hạn (mục 9.2) ----------
export const WS_MAX_FRAME_BYTES = 16 * 1024; // cả frame tối đa 16 KB
export const WS_MAX_CHAT_CIPHERTEXT_BYTES = 8 * 1024; // payload.ct giải base64 ra tối đa 8 KB
export const WS_HISTORY_PAGE_SIZE = 50; // chat.history trả tối đa 50 tin mỗi lần

/**
 * Trường danh tính client KHÔNG được tự khai (mục 9.2). Danh tính do server đóng dấu từ vé.
 * Xem cách xử lý ở server/src/task/present/ws/pipeline.js (bước validateFrameSchema).
 */
export const WS_IDENTITY_FIELDS = Object.freeze(['senderId', 'role', 'from', 'admin']);

/** Các loại tin client được gửi (mục 9.3). Loại khác (ví dụ admin.broadcast) là bị từ chối. */
export const WS_CLIENT_TYPES = Object.freeze([
  'room.join',
  'room.leave',
  'chat.send',
  'chat.history',
  'chat.typing',
  'security.report',
]);

// ---------- Các mảnh nhỏ ----------

const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

/**
 * Số byte thật của một chuỗi base64, tính bằng công thức thay vì Buffer (để chạy được trong
 * trình duyệt): cứ 4 ký tự base64 là 3 byte, trừ đi số dấu = đệm ở cuối.
 */
export const base64ByteLength = text =>
  (text.length / 4) * 3 - (text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0);

/** Chuỗi base64 đúng chuẩn (độ dài chia hết cho 4) mà giải ra từ minBytes đến maxBytes byte. */
const base64OfSize = (minBytes, maxBytes) =>
  z
    .string()
    .regex(BASE64_PATTERN, 'Phải là chuỗi base64')
    .refine(text => text.length % 4 === 0, 'Độ dài base64 không hợp lệ')
    .refine(text => {
      const byteLength = base64ByteLength(text);
      return byteLength >= minBytes && byteLength <= maxBytes;
    }, `Phải dài từ ${minBytes} đến ${maxBytes} byte`);

/**
 * taskId: đúng chuỗi UUID v4 36 ký tự. z.string() đã loại object và mảng: kẻ tấn công gửi
 * { "$gt": "" } hay ["a", "b"] để thử lừa câu truy vấn đều bị chặn ở đây.
 */
const uuidV4 = z.string().regex(UUID_V4, 'Phải là UUID v4 chữ thường');

/**
 * Phần chung của MỌI frame client gửi (mục 9.2): v, type, id, ts, nonce.
 * ts và nonce ở đây chỉ kiểm ĐỊNH DẠNG. Kiểm "ts lệch không quá 30 giây" và "nonce chưa dùng
 * trong 60 giây" là lớp chống phát lại của M09 (M09-R04), vì cần trạng thái và đồng hồ server.
 */
const clientFrameBase = {
  v: z.literal(1),
  id: uuidV4, // mã tin do client sinh: chat.send dùng làm khóa chính của tin nhắn
  ts: z.number().int().nonnegative(), // thời điểm gửi (ms), nằm trong AAD của bản mã
  nonce: base64OfSize(16, 16),
  taskId: uuidV4,
};

/** Bản mã AES-GCM của một tin chat: iv đúng 12 byte, ct có ít nhất 16 byte tag của GCM. */
const chatPayloadSchema = z
  .object({
    ct: base64OfSize(16, WS_MAX_CHAT_CIPHERTEXT_BYTES),
    iv: base64OfSize(12, 12),
  })
  .strict();

// ---------- Client → Server (mục 9.3) ----------

export const roomJoinSchema = z.object({ ...clientFrameBase, type: z.literal('room.join') }).strict();
export const roomLeaveSchema = z.object({ ...clientFrameBase, type: z.literal('room.leave') }).strict();
export const chatSendSchema = z
  .object({ ...clientFrameBase, type: z.literal('chat.send'), payload: chatPayloadSchema })
  .strict();
export const chatHistoryRequestSchema = z
  .object({
    ...clientFrameBase,
    type: z.literal('chat.history'),
    before: uuidV4.optional(), // id tin cũ nhất đang có; bỏ trống là lấy tin mới nhất
  })
  .strict();
export const chatTypingSchema = z.object({ ...clientFrameBase, type: z.literal('chat.typing') }).strict();
export const securityReportSchema = z
  .object({
    ...clientFrameBase,
    type: z.literal('security.report'),
    kind: z.literal('XSS_PATTERN'),
    messageId: uuidV4, // tin bị báo; KHÔNG gửi nội dung tin (đã mã hóa đầu-cuối, server không được thấy)
  })
  .strict();

/**
 * Mọi frame client gửi. discriminatedUnion chọn đúng schema theo type, nên báo lỗi rõ ràng hơn
 * z.union (không phải thử lần lượt từng schema). type lạ thì lỗi ngay.
 */
export const clientFrameSchema = z.discriminatedUnion('type', [
  roomJoinSchema,
  roomLeaveSchema,
  chatSendSchema,
  chatHistoryRequestSchema,
  chatTypingSchema,
  securityReportSchema,
]);

// ---------- Server → Client (mục 9.3) ----------
// Không strict: server đời sau thêm trường mới thì giao diện cũ vẫn đọc được.

export const chatMessageSchema = z.object({
  type: z.literal('chat.message'),
  id: uuidV4,
  taskId: uuidV4,
  senderId: z.string(), // do server điền, là thứ người nhận dùng để dựng AAD khi giải mã
  senderName: z.string(),
  ts: z.number().int(),
  nonce: z.string(),
  ct: z.string(),
  iv: z.string(),
  kind: z.enum(['USER', 'SYSTEM']),
});

export const serverMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('room.joined'),
    taskId: uuidV4,
    members: z.array(z.object({ id: z.string(), name: z.string() })),
  }),
  chatMessageSchema,
  z.object({
    type: z.literal('chat.history'),
    taskId: uuidV4,
    messages: z.array(chatMessageSchema.omit({ type: true })),
    hasMore: z.boolean(),
  }),
  z.object({ type: z.literal('chat.purged'), taskId: uuidV4 }),
  z.object({ type: z.literal('task.updated'), taskId: uuidV4, status: z.string(), hasFeedback: z.boolean() }),
  z.object({
    type: z.literal('notify'),
    kind: z.enum(['ASSIGNED', 'FEEDBACK', 'SUBMITTED', 'REWORK', 'OVERDUE', 'CLOSED']),
    taskId: uuidV4,
  }),
  z.object({ type: z.literal('security.alert') }).passthrough(), // bản ghi security_events (M09)
  z.object({
    type: z.literal('security.stats'),
    connections: z.number(),
    msgPerSec: z.number(),
    rssMb: z.number(),
  }),
  z.object({ type: z.literal('error'), code: z.string(), message: z.string() }),
]);
