// Truy vấn bảng submissions: các phiên bản bài nộp (gói M05-R01, R07, BR-05).
//
// Nguyên tắc BR-05: mỗi lần nộp là một dòng MỚI với version tăng dần (v1, v2, ...). File này CHỈ có
// INSERT và SELECT, cố ý không có hàm UPDATE hay DELETE nội dung bài nộp: bản cũ không bao giờ bị
// ghi đè. Muốn biết Người nộp đã sửa gì giữa v1 và v2, Lãnh đạo luôn còn đủ cả hai.
// Database chặn thêm một lớp nữa: UNIQUE (task_id, version) trong 01_schema.sql.
import { query } from './pool.js';

/**
 * Số phiên bản tiếp theo của bài nộp: lớn nhất hiện có + 1 (chưa có bài nào thì là 1).
 * Phải gọi SAU KHI đã khóa dòng nhiệm vụ bằng FOR UPDATE (lockTaskRow), trong cùng transaction.
 * Nếu không khóa: hai lần nộp gửi cùng lúc cùng đọc "lớn nhất là 2", cùng định ghi v3. Có khóa thì
 * lần sau phải chờ lần trước ghi xong v3, rồi mới đọc ra 3 và ghi v4.
 */
export async function findNextSubmissionVersion(connection, taskId) {
  const [versionRows] = await connection.execute(
    'SELECT COALESCE(MAX(version), 0) + 1 AS next_version FROM submissions WHERE task_id = ?',
    [taskId],
  );
  return Number(versionRows[0].next_version);
}

export async function insertSubmission(connection, submission) {
  await connection.execute(
    'INSERT INTO submissions (id, task_id, version, submitter_id, enc_content, content_hash) VALUES (?, ?, ?, ?, ?, ?)',
    [
      submission.id,
      submission.taskId,
      submission.version,
      submission.submitterId,
      JSON.stringify(submission.encContent),
      submission.contentHash,
    ],
  );
}

/**
 * Các phiên bản bài nộp ĐÃ ĐƯỢC BLOCKCHAIN XÁC NHẬN (tx_hash có giá trị), cũ trước mới sau.
 * Bài đã lưu mà Người nộp chưa ký giao dịch thì coi như chưa nộp (BR-09), giống cách xử lý phản hồi.
 * Vì vậy số phiên bản Lãnh đạo thấy có thể nhảy cóc (v1, v3): v2 đã lưu nhưng không được ký.
 */
export async function findConfirmedSubmissions(taskId) {
  return query(
    'SELECT id, version, submitter_id, enc_content, content_hash, tx_hash, created_at FROM submissions WHERE task_id = ? AND tx_hash IS NOT NULL ORDER BY version',
    [taskId],
  );
}

/** Đánh dấu phiên bản bài nộp khớp submissionHash là đã lên chain (điền tx_hash). Không đụng nội dung. */
export async function markSubmissionConfirmed(connection, { taskId, contentHash, txHash }) {
  await connection.execute(
    'UPDATE submissions SET tx_hash = ? WHERE task_id = ? AND content_hash = ? AND tx_hash IS NULL',
    [txHash, taskId, contentHash],
  );
}

/** Hash nội dung của mọi phiên bản bài nộp (M04 confirm-tx dùng làm giá trị kỳ vọng của Submit). */
export async function findSubmissionContentHashes(taskId) {
  const submissionRows = await query('SELECT content_hash FROM submissions WHERE task_id = ?', [taskId]);
  return submissionRows.map(submissionRow => submissionRow.content_hash);
}
