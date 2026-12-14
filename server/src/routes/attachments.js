// Router /api/v1/attachments: upload và tải file đính kèm ĐÃ MÃ HÓA (gói M05-R10).
//
// Trình duyệt mã hóa file TRƯỚC khi gửi (AES-GCM, khóa file nằm trong encMeta, đã bọc lại). Server
// chỉ nhận một khối byte vô nghĩa, cất xuống đĩa và trả lại khi có người đủ quyền xin. Server không
// biết tên file, không biết đó là ảnh hay tài liệu, càng không đọc được nội dung.
//
// Ba biện pháp an toàn khi lưu file (M05-R10):
//   1. Lưu NGOÀI thư mục web (server/uploads, không có route nào phục vụ thẳng thư mục này). Nếu file
//      nằm trong thư mục web, kẻ tấn công có thể gõ thẳng đường dẫn tới file mà bỏ qua kiểm quyền.
//   2. Tên file trên đĩa là 32 byte NGẪU NHIÊN dạng hex, không dùng tên người dùng gửi lên. Tên do
//      người dùng đặt có thể là "../../src/app.js" (path traversal: ghi đè file của server), hoặc
//      đoán được để dò file của người khác.
//   3. Khi tải về luôn trả kiểu application/octet-stream và Content-Disposition: attachment, để
//      trình duyệt CHỈ TẢI XUỐNG, không mở ra. Nếu trình duyệt mở một file HTML hay SVG do kẻ gian
//      upload ngay trên tên miền của hệ thống, script trong đó sẽ chạy với quyền của người xem (XSS).
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, writeFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import { Router } from 'express';
import multer from 'multer';
import { ROLE, isUuidV4 } from '@taskledger/shared';
import { requireAuth, requireRole } from '../identity/index.js';
import { asyncHandler, httpError } from '../platform/http.js';
import { config } from '../platform/config.js';
import { insertAttachment, findAttachmentForDownload } from '../db/attachments.js';
import { findTaskForPolicy } from '../db/tasks.js';
import { canViewTask, canViewSubmissions, seesOnlyClosedSummary } from '../policy.js';
import { uploadFieldsSchema, MAX_ATTACHMENT_BYTES } from '../tasks/schemas.js';

export const attachmentsRouter = Router();

attachmentsRouter.use(requireAuth, requireRole(ROLE.LEADER, ROLE.STAFF));

// Ai được upload loại file nào: Lãnh đạo đính kèm vào form giao, Nhân viên đính kèm vào bài nộp.
const UPLOAD_ROLE_BY_PURPOSE = { TASK_FORM: ROLE.LEADER, SUBMISSION: ROLE.STAFF };

// multer đọc request dạng multipart (có file). Giữ file trong RAM thay vì ghi ra thư mục tạm: file tối
// đa 10 MB, và có đủ byte trong tay thì tính sha256 và ghi đúng một lần với tên ngẫu nhiên.
// Giới hạn đặt NGAY TẠI multer: file quá lớn bị dừng giữa chừng, server không phải nhận hết 1 GB rác
// rồi mới từ chối.
const receiveOneFile = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_ATTACHMENT_BYTES, files: 1, fields: 5, fieldSize: 8 * 1024 },
}).single('file');

/** Chạy multer như một hàm async, đổi lỗi của multer sang lỗi HTTP tiếng Việt. */
function parseMultipart(req, res) {
  return new Promise((resolve, reject) => {
    receiveOneFile(req, res, error => {
      if (!error) return resolve();
      if (error.code === 'LIMIT_FILE_SIZE') {
        return reject(httpError(413, 'TOO_LARGE', 'File vượt quá 10 MB.'));
      }
      reject(httpError(400, 'BAD_UPLOAD', 'Dữ liệu tải lên không hợp lệ.'));
    });
  });
}

const sha256Of = buffer => '0x' + createHash('sha256').update(buffer).digest('hex');

// ---------- POST /attachments: upload một file đã mã hóa ----------
attachmentsRouter.post(
  '/',
  asyncHandler(async (req, res) => {
    await parseMultipart(req, res);
    const uploader = req.user;

    if (!req.file) throw httpError(400, 'VALIDATION', 'Thiếu file.');
    const { purpose, encMeta } = uploadFieldsSchema.parse(req.body);
    if (UPLOAD_ROLE_BY_PURPOSE[purpose] !== uploader.role) {
      throw httpError(403, 'FORBIDDEN', 'Bạn không được tải lên loại file này.');
    }
    // File mã hóa AES-GCM luôn có ít nhất 16 byte tag: ngắn hơn chắc chắn không phải bản mã thật.
    if (req.file.size < 16) throw httpError(400, 'VALIDATION', 'File không phải bản mã hợp lệ.');

    const attachmentId = randomUUID();
    const storageKey = randomBytes(32).toString('hex'); // tên trên đĩa: 64 ký tự hex ngẫu nhiên
    const fileHash = sha256Of(req.file.buffer); // server TỰ tính, đưa vào formHash/submissionHash sau này

    // Ghi file trước, ghi database sau. Cờ 'wx': chỉ tạo file MỚI, nếu tên đã có (gần như không thể với
    // 32 byte ngẫu nhiên) thì báo lỗi chứ không ghi đè file của người khác. Quyền 0o600: chỉ tài khoản
    // chạy server đọc được.
    await mkdir(config.uploadDir, { recursive: true });
    const storagePath = path.join(config.uploadDir, storageKey);
    await writeFile(storagePath, req.file.buffer, { flag: 'wx', mode: 0o600 });

    try {
      await insertAttachment({
        id: attachmentId,
        ownerId: uploader.id,
        purpose,
        storageKey,
        encMeta,
        sizeBytes: req.file.size,
        sha256: fileHash,
      });
    } catch (error) {
      // Ghi database lỗi thì xóa file vừa ghi: không để file "mồ côi" chiếm đĩa mà không ai quản lý.
      await unlink(storagePath).catch(() => {});
      throw error;
    }

    res.status(201).json({ id: attachmentId, sha256: fileHash, sizeBytes: req.file.size });
  }),
);

/**
 * Người dùng có được tải file này không: quyền đi theo FORM CHỨA FILE (M05-R10).
 *   - File của form giao: ai xem được nhiệm vụ (và không bị giới hạn ở bản tóm tắt BR-07) thì tải được.
 *   - File của bài nộp: chỉ Lãnh đạo của nhiệm vụ, giống quyền xem bài nộp (GĐ7).
 *   - File chưa gắn vào form nào: chỉ chính người đã upload.
 */
async function canDownloadAttachment(user, attachment) {
  if (attachment.task_id) {
    const task = await findTaskForPolicy(attachment.task_id);
    return Boolean(task) && canViewTask(user, task) && !seesOnlyClosedSummary(user, task);
  }
  if (attachment.submission_id) {
    const task = await findTaskForPolicy(attachment.submission_task_id);
    return Boolean(task) && canViewSubmissions(user, task);
  }
  return attachment.owner_id === user.id;
}

// ---------- GET /attachments/:id: tải bản mã của file ----------
attachmentsRouter.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const notFound = httpError(404, 'NOT_FOUND', 'Không tìm thấy file.');
    if (!isUuidV4(req.params.id)) throw notFound;

    const attachment = await findAttachmentForDownload(req.params.id);
    // Không có quyền cũng trả 404 như không tồn tại: cùng lý do với nhiệm vụ (GĐ3).
    if (!attachment || !(await canDownloadAttachment(req.user, attachment))) throw notFound;

    // storage_key do chính server sinh, nhưng vẫn kiểm đúng 64 ký tự hex trước khi ghép đường dẫn:
    // lỡ database bị sửa thành "../.env" thì cũng không đọc được file ngoài thư mục upload.
    if (!/^[0-9a-f]{64}$/.test(attachment.storage_key)) throw notFound;

    res.set('Content-Type', 'application/octet-stream');
    res.set('Content-Disposition', `attachment; filename="${attachment.id}.bin"`);
    res.sendFile(attachment.storage_key, { root: config.uploadDir, dotfiles: 'deny' }, error => {
      if (error && !res.headersSent)
        res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Không tìm thấy file.' } });
    });
  }),
);
