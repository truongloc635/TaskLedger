// Truy vấn bảng attachments: file đính kèm ĐÃ MÃ HÓA (gói M05-R01, R10).
//
// Vòng đời một file đính kèm của form giao:
//   1. Lãnh đạo upload file trước (POST /attachments, GĐ8). Lúc này task_id = NULL: file "chưa
//      thuộc nhiệm vụ nào".
//   2. Lãnh đạo tạo nhiệm vụ, gửi kèm attachmentIds. Server gắn task_id cho các file đó.
// File của bài nộp cũng vậy, chỉ khác là gắn submission_id (khi Người nộp gửi bài, GĐ5).
// Hàm ở đây phục vụ bước 2.
import { query } from '../../../platform/pool.js';

/**
 * Tìm VÀ KHÓA một file sắp được gắn vào nhiệm vụ mới. Chỉ trả về file khi đủ 3 điều kiện:
 *   - owner_id = người tạo nhiệm vụ: không ai được gắn file của người khác vào nhiệm vụ của mình
 *     (M05-R04 "attachmentIds thuộc người tạo").
 *   - purpose = 'TASK_FORM': file upload cho bài nộp không được dùng làm file của form giao.
 *   - task_id IS NULL: file chưa thuộc nhiệm vụ nào, nên một file không bị gắn vào hai nhiệm vụ.
 *
 * FOR UPDATE: khóa dòng này tới hết transaction. Nếu không khóa, hai request tạo nhiệm vụ gửi cùng
 * lúc với cùng một file có thể cùng thấy "task_id IS NULL" rồi cùng gắn được. Có khóa thì request
 * sau phải chờ request trước xong, lúc đó task_id đã có giá trị nên nó không tìm thấy file nữa.
 * Đây là cùng kỹ thuật chống chạy song song đã dùng ở khóa tài khoản của M02 (lockout.js).
 */
export async function lockUnusedTaskFormAttachment(connection, { attachmentId, ownerId }) {
  const [attachmentRows] = await connection.execute(
    `SELECT id, sha256 FROM attachments
     WHERE id = ? AND owner_id = ? AND purpose = 'TASK_FORM' AND task_id IS NULL
     FOR UPDATE`,
    [attachmentId, ownerId],
  );
  return attachmentRows[0] || null;
}

export async function attachToTask(connection, { attachmentId, taskId }) {
  await connection.execute('UPDATE attachments SET task_id = ? WHERE id = ?', [taskId, attachmentId]);
}

export async function findTaskAttachments(taskId) {
  return query('SELECT id, sha256, size_bytes, enc_meta FROM attachments WHERE task_id = ?', [taskId]);
}

/**
 * Giống lockUnusedTaskFormAttachment nhưng cho file của BÀI NỘP: purpose = 'SUBMISSION', chủ file là
 * Người nộp, và file chưa thuộc bài nộp nào (submission_id IS NULL). Một file không thể vừa nằm
 * trong bài v1 vừa nằm trong bài v2: mỗi phiên bản giữ nguyên bộ file của riêng nó (BR-05).
 */
export async function lockUnusedSubmissionAttachment(connection, { attachmentId, ownerId }) {
  const [attachmentRows] = await connection.execute(
    `SELECT id, sha256 FROM attachments
     WHERE id = ? AND owner_id = ? AND purpose = 'SUBMISSION' AND submission_id IS NULL
     FOR UPDATE`,
    [attachmentId, ownerId],
  );
  return attachmentRows[0] || null;
}

export async function attachToSubmission(connection, { attachmentId, submissionId }) {
  await connection.execute('UPDATE attachments SET submission_id = ? WHERE id = ?', [
    submissionId,
    attachmentId,
  ]);
}

/** File đính kèm của một phiên bản bài nộp. enc_meta (tên gốc, kiểu file) vẫn là bản mã. */
export async function findSubmissionAttachments(submissionId) {
  return query('SELECT id, sha256, size_bytes, enc_meta FROM attachments WHERE submission_id = ?', [
    submissionId,
  ]);
}

// ---------- Upload và tải file (GĐ8, M05-R10) ----------

export async function insertAttachment({ id, ownerId, purpose, storageKey, encMeta, sizeBytes, sha256 }) {
  await query(
    'INSERT INTO attachments (id, owner_id, purpose, storage_key, enc_meta, size_bytes, sha256) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [id, ownerId, purpose, storageKey, JSON.stringify(encMeta), sizeBytes, sha256],
  );
}

/**
 * File kèm thông tin "file này nằm trong form nào", để quyết định ai được tải:
 *   - task_id có giá trị: file của form giao nhiệm vụ;
 *   - submission_id có giá trị: file của bài nộp, submission_task_id là nhiệm vụ chứa bài nộp đó;
 *   - cả hai đều trống: file mới upload, chưa gắn vào form nào.
 * LEFT JOIN: file chưa thuộc bài nộp nào vẫn phải tìm ra được (JOIN thường sẽ bỏ mất).
 */
export async function findAttachmentForDownload(attachmentId) {
  const attachmentRows = await query(
    `SELECT attachments.id, attachments.owner_id, attachments.task_id, attachments.submission_id,
            attachments.storage_key, submissions.task_id AS submission_task_id
     FROM attachments
     LEFT JOIN submissions ON submissions.id = attachments.submission_id
     WHERE attachments.id = ?`,
    [attachmentId],
  );
  return attachmentRows[0] || null;
}
