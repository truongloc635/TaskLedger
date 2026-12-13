// Kiểm toàn vẹn (M07-R10, US-21), bản tập trung: so bản mã server đưa cho mình với hash đã ghi trong
// nhật ký task_events (GET /tasks/:id/history).
//
// Trình duyệt TỰ TÍNH LẠI hash bằng đúng công thức của server (shared/taskHashes.js), không tin con số
// hash server gửi kèm. Nhờ vậy phát hiện được trường hợp ai đó sửa bản mã trong database (UPDATE
// tasks SET enc_title = ...) mà không sửa được nhật ký: tài khoản ứng dụng chỉ có quyền INSERT,
// SELECT trên task_events.
//
// Giới hạn ở giai đoạn này (sẽ vá ở các GĐ sau): người có quyền root MySQL vẫn sửa được CẢ bản mã lẫn
// nhật ký cho khớp nhau. Chuỗi hash, chữ ký của người dùng và mốc neo ở GĐ5 đến GĐ7 là để chặn việc đó.
import { computeFormHash, computeReasonHash, computeSubmissionHash, sha256Hex } from '@taskledger/shared';
import { api } from '../api/client.js';

const MATCHED = { ok: true, message: 'Toàn vẹn: hash khớp với nhật ký.' };
const CHANGED = { ok: false, message: 'Đã bị thay đổi: hash không khớp với nhật ký.' };

/** Nhật ký hành động của nhiệm vụ: [{ action, actorId, actorName, dataHash, at }]. */
export async function readTaskHistory(taskId) {
  const { data } = await api.get(`/tasks/${taskId}/history`);
  return data.items;
}

/** sha256 của bản mã file, tự tính sau khi tải về (không tin cột sha256 server trả). */
async function hashDownloadedAttachment(attachment) {
  const { data } = await api.get(`/attachments/${attachment.id}`, { responseType: 'arraybuffer' });
  return sha256Hex(new Uint8Array(data));
}

/**
 * Kiểm form giao: formHash tự tính từ bản mã tiêu đề, mô tả, file tải về, cấp mật, hạn chót, thành
 * viên phải bằng dataHash của dòng nhật ký 'create'.
 * @param {object} task chi tiết nhiệm vụ từ GET /tasks/:id
 * @param {object[]} history kết quả readTaskHistory
 */
export async function verifyTaskForm(task, history) {
  const createEvent = history.find(historyItem => historyItem.action === 'create');
  if (!createEvent) return { ok: false, message: 'Không thấy dòng giao nhiệm vụ trong nhật ký.' };

  const attachmentHashes = [];
  for (const attachment of task.attachments ?? [])
    attachmentHashes.push(await hashDownloadedAttachment(attachment));

  const recomputedHash = await computeFormHash({
    encTitle: task.encTitle,
    encDescription: task.encDescription,
    attachmentHashes,
    classification: task.classification,
    deadlineSeconds: Math.floor(new Date(task.deadline).getTime() / 1000),
    memberIds: task.memberIds,
    submitterId: task.submitterId,
  });
  return recomputedHash === createEvent.dataHash ? MATCHED : CHANGED;
}

/** Kiểm một lý do (phản hồi hoặc yêu cầu làm lại): hash tự tính phải có trong nhật ký. */
export async function verifyReason(encReason, history) {
  const reasonHash = await computeReasonHash(encReason);
  const isInHistory = history.some(
    historyItem =>
      (historyItem.action === 'feedback' || historyItem.action === 'rework') &&
      historyItem.dataHash === reasonHash,
  );
  return isInHistory ? MATCHED : CHANGED;
}

/** Kiểm một bài nộp: submissionHash tự tính phải là dataHash của một dòng 'submit' trong nhật ký. */
export async function verifySubmission(submission, taskId, history) {
  const attachmentHashes = [];
  for (const attachment of submission.attachments ?? [])
    attachmentHashes.push(await hashDownloadedAttachment(attachment));
  const recomputedHash = await computeSubmissionHash({
    taskId,
    version: submission.version,
    encContent: submission.encContent,
    attachmentHashes,
  });
  const isInHistory = history.some(
    historyItem => historyItem.action === 'submit' && historyItem.dataHash === recomputedHash,
  );
  return isInHistory ? MATCHED : CHANGED;
}
