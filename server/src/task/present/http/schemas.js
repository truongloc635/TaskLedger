// Schema zod kiểm tra body của API nhiệm vụ (gói M05-R04).
//
// Vì sao phải kiểm tra kỹ ở server dù giao diện (M07) đã kiểm tra rồi:
//   kẻ tấn công không cần dùng giao diện. Họ gọi thẳng API bằng curl hay Postman và gửi bất cứ thứ
//   gì. Kiểm tra ở trình duyệt chỉ để người dùng thấy lỗi sớm; kiểm tra ở server mới là kiểm tra
//   thật (R-ACL-03: "không tin dữ liệu từ trình duyệt").
//
// .strict(): body có trường lạ là từ chối luôn. Không âm thầm bỏ qua, để không ai nhét thêm trường
// như "status": "COMPLETED" hay "leaderId": "<id người khác>" mà hy vọng server ghi theo.
import { z } from 'zod';
import { UUID_V4 } from '@taskledger/shared';
import { publicKeySchema } from '../../../platform/jwkSchema.js';
import { MIN_DEADLINE_AHEAD_SECONDS } from '../../domain/taskRules.js';

// ---------- Giới hạn (M05-R04, BR-01) ----------
export const MAX_TITLE_BYTES = 1024; // tiêu đề sau khi giải base64 tối đa 1 KB
export const MAX_DESCRIPTION_BYTES = 8 * 1024; // mô tả tối đa 8 KB
export const MIN_MEMBERS = 1;
export const MAX_MEMBERS = 10; // BR-01: tối đa 10 thành viên một nhiệm vụ
export const MAX_ATTACHMENTS_PER_FORM = 5;
export { MIN_DEADLINE_AHEAD_SECONDS }; // luật nằm ở domain/taskRules.js

// ---------- Các mảnh nhỏ dùng lại ----------

const uuidV4 = z.string().regex(UUID_V4, 'Phải là UUID v4 chữ thường');
const base64Text = z.string().regex(/^[A-Za-z0-9+/]+={0,2}$/, 'Phải là chuỗi base64');

/**
 * Chuỗi base64 mà khi GIẢI MÃ ra có số byte trong khoảng [minBytes, maxBytes].
 * Vì sao đo sau khi giải mã: base64 làm dữ liệu dài thêm khoảng 33%. Giới hạn "1 KB" trong tài liệu
 * là 1 KB dữ liệu thật, không phải 1 KB chữ base64.
 */
const base64OfSize = (minBytes, maxBytes) =>
  base64Text.refine(text => {
    const byteLength = Buffer.from(text, 'base64').length;
    return byteLength >= minBytes && byteLength <= maxBytes;
  }, `Phải dài từ ${minBytes} đến ${maxBytes} byte`);

/**
 * Bản mã AES-GCM { ct, iv } do trình duyệt tạo (thư viện M06).
 * - iv đúng 12 byte: kích thước chuẩn của AES-GCM.
 * - ct ít nhất 16 byte: AES-GCM luôn gắn thêm "tag" 16 byte để phát hiện bản mã bị sửa, nên bản
 *   mã ngắn hơn 16 byte chắc chắn là rác. Giới hạn trên cộng thêm 16 byte tag đó.
 */
const ciphertextSchema = maxPlainBytes =>
  z
    .object({
      ct: base64OfSize(16, maxPlainBytes + 16),
      iv: base64OfSize(12, 12),
    })
    .strict();

/**
 * Khóa nhiệm vụ đã BỌC cho một người (ECIES): { ct, iv, ephPub }.
 * Khóa nhiệm vụ là khóa AES 32 byte, bọc lại bằng khóa công khai của người nhận. ephPub là khóa
 * công khai "dùng một lần" mà người nhận cần để mở bọc. Server chỉ lưu, không mở được vì không có
 * khóa bí mật của ai cả.
 */
export const keyWrapSchema = z
  .object({
    ct: base64OfSize(32 + 16, 32 + 16), // đúng 32 byte khóa + 16 byte tag
    iv: base64OfSize(12, 12),
    ephPub: publicKeySchema, // dùng lại schema khóa công khai P-256 của M02
  })
  .strict();

// ---------- Chữ ký hành động (A GĐ6) ----------

/**
 * Chữ ký của người làm, gửi kèm MỌI hành động (kể cả giao nhiệm vụ):
 *   value     64 byte r ‖ s (ECDSA P-256), base64
 *   signedAt  thời điểm ký, ISO 8601 đúng mili giây và múi giờ Z (ví dụ 2026-12-12T01:02:03.456Z).
 *             Bắt đúng một dạng vì chuỗi này nằm trong câu được ký: hai cách viết cùng một thời điểm
 *             sẽ ra hai câu khác nhau, chữ ký sẽ không khớp.
 * Body chỉ có chữ ký, KHÔNG có câu được ký: server tự dựng lại câu đó (task/domain/actionSignature.js).
 */
export const actionSignatureSchema = z
  .object({
    value: base64OfSize(64, 64),
    signedAt: z.string().datetime({ precision: 3 }),
  })
  .strict();

/** Body của hành động không kèm dữ liệu (nhận việc, hoàn thành, hủy): chỉ có chữ ký. */
export const signedOnlySchema = z.object({ signature: actionSignatureSchema }).strict();

// ---------- POST /tasks ----------

const memberSchema = z
  .object({
    userId: uuidV4,
    keyWrap: keyWrapSchema,
  })
  .strict();

export const createTaskSchema = z
  .object({
    id: uuidV4, // trình duyệt tự sinh (M05-R01)
    classification: z.number().int().min(1).max(3),
    encTitle: ciphertextSchema(MAX_TITLE_BYTES),
    encDescription: ciphertextSchema(MAX_DESCRIPTION_BYTES),
    // Hạn chót tính bằng GIÂY (Unix time), cùng đơn vị với công thức formHash.
    // GĐ1 nhận chuỗi ngày ISO; đổi sang giây để giá trị lưu và giá trị băm là MỘT con số, không
    // phải đổi qua đổi lại rồi lệch nhau vì làm tròn.
    deadline: z.number().int().positive(),
    submitterId: uuidV4,
    leaderKeyWrap: keyWrapSchema,
    members: z.array(memberSchema).min(MIN_MEMBERS).max(MAX_MEMBERS),
    attachmentIds: z.array(uuidV4).max(MAX_ATTACHMENTS_PER_FORM).default([]),
    signature: actionSignatureSchema, // Lãnh đạo ký formHash (A GĐ6)
  })
  .strict()
  // Các điều kiện liên quan NHIỀU trường cùng lúc thì kiểm ở đây (BR-01):
  .refine(body => new Set(body.members.map(member => member.userId)).size === body.members.length, {
    message: 'Một người không được có mặt hai lần trong danh sách thành viên',
  })
  .refine(body => body.members.some(member => member.userId === body.submitterId), {
    message: 'Người nộp phải là một trong các thành viên',
  })
  .refine(body => new Set(body.attachmentIds).size === body.attachmentIds.length, {
    message: 'File đính kèm bị lặp',
  });

// ---------- GET /tasks?status=&page= ----------

// Tham số trên URL luôn là CHUỖI ("2"), nên dùng z.coerce để đổi sang số trước khi kiểm tra.
export const listTasksQuerySchema = z
  .object({
    status: z.enum(['ASSIGNED', 'IN_PROGRESS', 'SUBMITTED', 'COMPLETED', 'CANCELLED']).optional(),
    page: z.coerce.number().int().min(1).max(10_000).default(1),
  })
  .strict();

// ---------- GET /tasks/deadlines?from=&to= (lịch hạn chót, SC06B) ----------

const DEADLINE_RANGE_MAX_DAYS = 62; // đủ cho lịch một tháng kèm vài ngày tháng trước, tháng sau
const MS_PER_DAY = 24 * 60 * 60 * 1000;

// from, to là thời điểm ISO ("2026-12-01T00:00:00.000Z"). z.coerce.date đổi chuỗi thành Date; chuỗi
// không phải ngày thì ra Invalid Date và bị .refine dưới chặn. Giới hạn độ dài khoảng ngày để một yêu
// cầu không bắt database quét hết mọi nhiệm vụ.
export const listDeadlinesQuerySchema = z
  .object({ from: z.coerce.date(), to: z.coerce.date() })
  .strict()
  .refine(range => !Number.isNaN(range.from.getTime()) && !Number.isNaN(range.to.getTime()), {
    message: 'Ngày không hợp lệ',
  })
  .refine(range => range.to > range.from, { message: 'Ngày kết thúc phải sau ngày bắt đầu' })
  .refine(range => range.to - range.from <= DEADLINE_RANGE_MAX_DAYS * MS_PER_DAY, {
    message: `Khoảng ngày tối đa ${DEADLINE_RANGE_MAX_DAYS} ngày`,
  });

// ---------- Các hành động trên nhiệm vụ (GĐ5, M05-R07) ----------

export const MAX_REASON_BYTES = 2 * 1024; // lý do "không làm được", lý do làm lại: tối đa 2 KB
// Bài nộp: tối đa 32 KB. Giới hạn chung của express.json là 64 KB, và base64 làm dữ liệu dài thêm
// khoảng 1/3, nên 32 KB dữ liệu thật vẫn lọt vừa. Nội dung lớn hơn thì đính kèm file (GĐ8).
export const MAX_SUBMISSION_BYTES = 32 * 1024;

/**
 * Bản mã ECIES { ct, iv, ephPub }: mã hóa bằng khóa CÔNG KHAI của Lãnh đạo. Bài nộp dùng loại này,
 * không dùng khóa nhiệm vụ như tiêu đề, mô tả. Hệ quả (R-ACL-05): chỉ Lãnh đạo giải mã được bài nộp;
 * các thành viên khác cùng nhiệm vụ, dù có khóa nhiệm vụ, cũng không đọc được.
 */
const eciesCiphertextSchema = maxPlainBytes =>
  z
    .object({
      ct: base64OfSize(16, maxPlainBytes + 16),
      iv: base64OfSize(12, 12),
      ephPub: publicKeySchema,
    })
    .strict();

/** POST /tasks/:id/feedback (T3) và POST /tasks/:id/rework (T5): lý do mã hóa bằng khóa nhiệm vụ. */
export const reasonSchema = z
  .object({ encReason: ciphertextSchema(MAX_REASON_BYTES), signature: actionSignatureSchema })
  .strict();

/** POST /tasks/:id/submissions (T4). */
export const submissionSchema = z
  .object({
    encContent: eciesCiphertextSchema(MAX_SUBMISSION_BYTES),
    attachmentIds: z.array(uuidV4).max(MAX_ATTACHMENTS_PER_FORM).default([]),
    // Người nộp ký submissionHash. Hash này có số phiên bản: trình duyệt tự tính = số lần làm lại + 1
    // (mỗi lần nộp chỉ mở lại được bằng một lần "làm lại"). Đoán sai thì chữ ký không khớp, 400.
    signature: actionSignatureSchema,
  })
  .strict()
  .refine(body => new Set(body.attachmentIds).size === body.attachmentIds.length, {
    message: 'File đính kèm bị lặp',
  });

// ---------- GET /archive?status=&month=&page= (GĐ7) ----------

export const archiveQuerySchema = z
  .object({
    status: z.enum(['COMPLETED', 'CANCELLED']).optional(), // kho chỉ có nhiệm vụ đã kết thúc
    month: z
      .string()
      .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Tháng có dạng YYYY-MM, ví dụ 2026-12')
      .optional(),
    page: z.coerce.number().int().min(1).max(10_000).default(1),
  })
  .strict();

// ---------- POST /attachments (GĐ8, M05-R10) ----------

// 10 MB dữ liệu thật + 16 byte tag của AES-GCM: file đã mã hóa luôn dài hơn file gốc đúng 16 byte.
// Cùng con số với ràng buộc chk_att_size trong 01_schema.sql.
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024 + 16;
export const MAX_ENC_META_BYTES = 1024; // tên gốc, kiểu MIME, khóa file: vài trăm byte là đủ

// Trường văn bản đi kèm file trong multipart. encMeta gửi dạng chuỗi JSON (multipart chỉ có chuỗi),
// nên phải JSON.parse trước khi kiểm bằng ciphertextSchema.
export const uploadFieldsSchema = z
  .object({
    purpose: z.enum(['TASK_FORM', 'SUBMISSION']),
    encMeta: z
      .string()
      .max(4096)
      .transform((text, context) => {
        try {
          return JSON.parse(text);
        } catch {
          context.addIssue({ code: z.ZodIssueCode.custom, message: 'encMeta phải là JSON' });
          return z.NEVER;
        }
      })
      .pipe(ciphertextSchema(MAX_ENC_META_BYTES)),
  })
  .strict();

// ---------- Mốc neo của chuỗi nhật ký (A GĐ7) ----------

const sha256HexSchema = z.string().regex(/^0x[0-9a-f]{64}$/i);

/** Hình dạng một file mốc neo nạp lên. strict: trường lạ là file đã bị can thiệp hoặc nạp nhầm file. */
export const chainAnchorSchema = z
  .object({
    lastEventId: z.number().int().min(0),
    lastEntryHash: sha256HexSchema,
    eventCount: z.number().int().min(0),
    issuedAt: z.string().datetime({ precision: 3 }),
    keyId: sha256HexSchema,
    signature: z.string().regex(/^[A-Za-z0-9+/]{86}==$/), // 64 byte r ‖ s
  })
  .strict();
