// Use case file đính kèm ĐÃ MÃ HÓA (gói M05-R10): upload và quyết định ai được tải.
//
// Trình duyệt mã hóa file TRƯỚC khi gửi (AES-GCM, khóa file nằm trong encMeta, đã bọc lại). Server
// chỉ nhận một khối byte vô nghĩa, cất xuống đĩa (port FileStorage) và trả lại khi có người đủ quyền
// xin. Server không biết tên file, không biết đó là ảnh hay tài liệu, càng không đọc được nội dung.
import { createHash, randomUUID } from 'node:crypto';
import { ROLE, isUuidV4 } from '@taskledger/shared';
import { appError, ERROR_KIND } from '../../platform/errors.js';
import { canViewTask, canViewSubmissions, seesOnlyClosedSummary } from '../domain/policy.js';

// Ai được upload loại file nào: Lãnh đạo đính kèm vào form giao, Nhân viên đính kèm vào bài nộp.
const UPLOAD_ROLE_BY_PURPOSE = { TASK_FORM: ROLE.LEADER, SUBMISSION: ROLE.STAFF };

// File mã hóa AES-GCM luôn có ít nhất 16 byte tag: ngắn hơn chắc chắn không phải bản mã thật.
const MIN_CIPHERTEXT_BYTES = 16;

const sha256Of = buffer => '0x' + createHash('sha256').update(buffer).digest('hex');
const fileNotFound = () => appError(ERROR_KIND.NOT_FOUND, 'NOT_FOUND', 'Không tìm thấy file.');

/**
 * @param {object} deps
 * @param {object} deps.attachments  AttachmentRepository
 * @param {import('./port/ports.js').TaskRepository} deps.tasks
 * @param {import('./port/ports.js').FileStorage} deps.files
 */
export function makeAttachmentService({ attachments, tasks, files }) {
  /**
   * Cất một file đã mã hóa. Ghi file trước, ghi database sau; ghi database lỗi thì xóa file vừa ghi,
   * không để file "mồ côi" chiếm đĩa mà không ai quản lý.
   * @returns {Promise<{ id: string, sha256: string, sizeBytes: number }>}
   */
  async function upload(uploader, { purpose, encMeta, buffer }) {
    if (UPLOAD_ROLE_BY_PURPOSE[purpose] !== uploader.role) {
      throw appError(ERROR_KIND.FORBIDDEN, 'FORBIDDEN', 'Bạn không được tải lên loại file này.');
    }
    if (buffer.length < MIN_CIPHERTEXT_BYTES) {
      throw appError(ERROR_KIND.INVALID, 'VALIDATION', 'File không phải bản mã hợp lệ.');
    }

    const attachmentId = randomUUID();
    const fileHash = sha256Of(buffer); // server TỰ tính, đưa vào formHash/submissionHash sau này
    const storageKey = await files.save(buffer);
    try {
      await attachments.insertAttachment({
        id: attachmentId,
        ownerId: uploader.id,
        purpose,
        storageKey,
        encMeta,
        sizeBytes: buffer.length,
        sha256: fileHash,
      });
    } catch (error) {
      await files.remove(storageKey);
      throw error;
    }
    return { id: attachmentId, sha256: fileHash, sizeBytes: buffer.length };
  }

  /**
   * Người dùng có được tải file này không: quyền đi theo FORM CHỨA FILE (M05-R10).
   *   - File của form giao: ai xem được nhiệm vụ (và không bị giới hạn ở bản tóm tắt BR-07) thì tải được.
   *   - File của bài nộp: chỉ Lãnh đạo của nhiệm vụ, giống quyền xem bài nộp (GĐ7).
   *   - File chưa gắn vào form nào: chỉ chính người đã upload.
   */
  async function canDownload(user, attachment) {
    if (attachment.task_id) {
      const task = await tasks.findTaskForPolicy(attachment.task_id);
      return Boolean(task) && canViewTask(user, task) && !seesOnlyClosedSummary(user, task);
    }
    if (attachment.submission_id) {
      const task = await tasks.findTaskForPolicy(attachment.submission_task_id);
      return Boolean(task) && canViewSubmissions(user, task);
    }
    return attachment.owner_id === user.id;
  }

  /**
   * Tìm file để tải. Không có quyền cũng báo "không tìm thấy" như không tồn tại (cùng lý do với
   * nhiệm vụ, GĐ3).
   * @returns {Promise<{ id: string, storageKey: string }>}
   */
  async function findForDownload(user, attachmentId) {
    if (!isUuidV4(attachmentId)) throw fileNotFound();
    const attachment = await attachments.findAttachmentForDownload(attachmentId);
    if (!attachment || !(await canDownload(user, attachment))) throw fileNotFound();
    // storage_key do chính server sinh, nhưng vẫn kiểm đúng dạng trước khi ghép đường dẫn: lỡ
    // database bị sửa thành "../.env" thì cũng không đọc được file ngoài thư mục upload.
    if (!files.isValidStorageKey(attachment.storage_key)) throw fileNotFound();
    return { id: attachment.id, storageKey: attachment.storage_key };
  }

  return { upload, findForDownload };
}
