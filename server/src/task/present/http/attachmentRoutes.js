// Router /api/v1/attachments: upload và tải file đính kèm ĐÃ MÃ HÓA (gói M05-R10).
//
// Trình duyệt mã hóa file TRƯỚC khi gửi (AES-GCM, khóa file nằm trong encMeta, đã bọc lại). Server
// chỉ nhận một khối byte vô nghĩa, cất xuống đĩa và trả lại khi có người đủ quyền xin. Server không
// biết tên file, không biết đó là ảnh hay tài liệu, càng không đọc được nội dung.
//
// Route chỉ lo phần HTTP (nhận multipart, gửi file về); quyền và cách cất file nằm ở
// application/attachmentService.js và infra/storage/fileStorage.js.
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
import { Router } from 'express';
import multer from 'multer';
import { ROLE } from '@taskledger/shared';
import { requireAuth, requireRole } from '../../infra/inprocess/identity.js';
import { asyncHandler, httpError } from '../../../platform/http.js';
import { storageRoot } from '../../infra/storage/fileStorage.js';
import { attachmentService } from '../../wiring.js';
import { uploadFieldsSchema, MAX_ATTACHMENT_BYTES } from './schemas.js';

export const attachmentsRouter = Router();

attachmentsRouter.use(requireAuth, requireRole(ROLE.LEADER, ROLE.STAFF));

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

// ---------- POST /attachments: upload một file đã mã hóa ----------
attachmentsRouter.post(
  '/',
  asyncHandler(async (req, res) => {
    await parseMultipart(req, res);
    if (!req.file) throw httpError(400, 'VALIDATION', 'Thiếu file.');
    const { purpose, encMeta } = uploadFieldsSchema.parse(req.body);

    const uploaded = await attachmentService.upload(req.user, { purpose, encMeta, buffer: req.file.buffer });
    res.status(201).json(uploaded);
  }),
);

// ---------- GET /attachments/:id: tải bản mã của file ----------
attachmentsRouter.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const { id, storageKey } = await attachmentService.findForDownload(req.user, req.params.id);

    // Luôn trả kiểu application/octet-stream và Content-Disposition: attachment, để trình duyệt CHỈ
    // TẢI XUỐNG, không mở ra (chống XSS bằng file HTML, SVG do kẻ gian upload).
    res.set('Content-Type', 'application/octet-stream');
    res.set('Content-Disposition', `attachment; filename="${id}.bin"`);
    res.sendFile(storageKey, { root: storageRoot(), dotfiles: 'deny' }, error => {
      if (error && !res.headersSent)
        res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Không tìm thấy file.' } });
    });
  }),
);
