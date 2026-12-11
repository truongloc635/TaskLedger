// Mã hóa, giải mã dữ liệu nhiệm vụ trên trình duyệt (M07-R04, dùng thư viện M06).
//
// Mỗi nhiệm vụ có MỘT khóa AES (khóa nhiệm vụ). Tiêu đề, mô tả, lý do, tin chat, thông tin file đều mã
// hóa bằng khóa này. Khóa nhiệm vụ được bọc (ECIES) riêng cho Lãnh đạo và từng thành viên; server
// chỉ giữ các bản bọc, không mở được bản nào.
import { computeFormHash } from '@taskledger/shared';
import { api } from '../api/client.js';
import {
  newTaskKey,
  wrapKeyFor,
  unwrapKey,
  taskKeyInfo,
  encryptText,
  decryptText,
  encryptFile,
  decryptFile,
  keyStore,
} from '../crypto/index.js';

/**
 * Khóa nhiệm vụ của MÌNH: lấy trong bộ nhớ nếu đã mở, không thì mở bản bọc keyWrap bằng khóa bí mật.
 * info gắn taskId và userId: bản bọc của nhiệm vụ A không mở được cho nhiệm vụ B (chống tráo bản bọc).
 */
export async function openTaskKey(task, myUserId) {
  const cachedKey = keyStore.getTaskKey(task.id);
  if (cachedKey) return cachedKey;
  const myPrivateKey = keyStore.getPrivateKey();
  if (!myPrivateKey) throw new Error('Chưa mở khóa mã hóa.');
  if (!task.keyWrap) throw new Error('Không có khóa nhiệm vụ cho tài khoản này.');
  const taskKey = await unwrapKey(task.keyWrap, myPrivateKey, taskKeyInfo(task.id, myUserId));
  keyStore.setTaskKey(task.id, taskKey);
  return taskKey;
}

/** Giải tiêu đề; lỗi (bản bọc hỏng, bị sửa) thì trả câu báo thay vì làm vỡ cả danh sách. */
export async function decryptTitleSafely(task, myUserId) {
  try {
    return await decryptText(await openTaskKey(task, myUserId), task.encTitle);
  } catch {
    return null;
  }
}

/**
 * Mã hóa rồi upload một file.
 *   - File của form giao (TASK_FORM): tên gốc, kiểu, khóa file mã hóa bằng khóa nhiệm vụ, gửi kèm dạng
 *     encMeta. Mọi thành viên có khóa nhiệm vụ nên đều mở được: đúng ý, ai được giao cũng cần đọc file.
 *   - File của bài nộp (SUBMISSION): KHÔNG để khóa file trong encMeta, vì đồng nghiệp cũng có khóa nhiệm
 *     vụ. Khóa file trả về cho người gọi để cho vào encContent (ECIES tới Lãnh đạo): chỉ Lãnh đạo mở được
 *     file, bảo đảm bằng mật mã chứ không chỉ bằng kiểm quyền ở server (R-ACL-05).
 * Server không biết tên file, kiểu file hay nội dung.
 * @param {'TASK_FORM'|'SUBMISSION'} purpose
 */
export async function encryptAndUploadFile(file, taskKey, purpose) {
  const { blob, fileKeyRaw, sha256 } = await encryptFile(file);
  const fileInfo = { name: file.name, mimeType: file.type || 'application/octet-stream' };
  const metaForServer = purpose === 'TASK_FORM' ? { ...fileInfo, fileKey: fileKeyRaw } : { purpose };
  const encMeta = await encryptText(taskKey, JSON.stringify(metaForServer));
  const formData = new FormData();
  formData.append('purpose', purpose);
  formData.append('encMeta', JSON.stringify(encMeta));
  formData.append('file', blob, 'encrypted.bin'); // tên thật đã mã hóa, không gửi lộ ra ngoài
  const { data } = await api.post('/attachments', formData);
  // Server tự băm bản mã; phải khớp hash trình duyệt tính, không thì file đã bị đổi trên đường đi.
  if (data.sha256 !== sha256) throw new Error('File tải lên bị thay đổi trên đường truyền.');
  return { id: data.id, sha256, fileKey: fileKeyRaw, ...fileInfo };
}

/** Giải encMeta của một file trong form giao: { name, mimeType, fileKey }. */
export async function decryptAttachmentMeta(attachment, taskKey) {
  return JSON.parse(await decryptText(taskKey, attachment.encMeta));
}

/** Tải bản mã một file rồi giải bằng khóa file. */
export async function downloadAndDecryptFile({ attachmentId, fileKey, mimeType, name }) {
  const { data } = await api.get(`/attachments/${attachmentId}`, { responseType: 'blob' });
  return { name, blob: await decryptFile(data, fileKey, mimeType) };
}

/** Lưu Blob thành file về máy người dùng. */
export function saveBlobAsFile(blob, fileName) {
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

/**
 * Dựng body POST /tasks từ dữ liệu form (SC07). Chưa có gì rời trình duyệt dưới dạng rõ.
 * @param {{
 *   title: string, description: string, classification: number, deadlineSeconds: number,
 *   members: Array<{ id: string, publicKey: object }>, submitterId: string, files: File[]
 * }} form
 * @param {{ id: string, publicKey: object }} leader Lãnh đạo (chính người giao)
 */
export async function buildCreateTaskBody(form, leader) {
  const taskId = crypto.randomUUID(); // trình duyệt sinh id: cần có id TRƯỚC để gắn vào info khi bọc khóa
  const taskKey = await newTaskKey();

  const uploadedFiles = [];
  for (const file of form.files) uploadedFiles.push(await encryptAndUploadFile(file, taskKey, 'TASK_FORM'));

  const body = {
    id: taskId,
    classification: form.classification,
    encTitle: await encryptText(taskKey, form.title),
    encDescription: await encryptText(taskKey, form.description),
    deadline: form.deadlineSeconds,
    submitterId: form.submitterId,
    // Bọc cho cả chính Lãnh đạo: không thì sau này chính người giao cũng không đọc lại được.
    leaderKeyWrap: await wrapKeyFor(taskKey, leader.publicKey, taskKeyInfo(taskId, leader.id)),
    members: await Promise.all(
      form.members.map(async member => ({
        userId: member.id,
        keyWrap: await wrapKeyFor(taskKey, member.publicKey, taskKeyInfo(taskId, member.id)),
      })),
    ),
    attachmentIds: uploadedFiles.map(uploadedFile => uploadedFile.id),
  };
  keyStore.setTaskKey(taskId, taskKey);
  return { body, attachmentHashes: uploadedFiles.map(uploadedFile => uploadedFile.sha256) };
}

/**
 * Tự tính lại formHash trên trình duyệt và so với hash server trả về TRƯỚC khi ký.
 * Vì sao: người ký giao dịch là Lãnh đạo. Nếu server (bị chiếm) trả một hash khác, Lãnh đạo sẽ ký
 * xác nhận một form mà mình không hề gửi. Tính lại bằng cùng công thức (shared) thì phát hiện được.
 */
export async function verifyFormHash(body, attachmentHashes, createResponse, selectedMembers) {
  const { createTaskArgs } = createResponse;
  // Ví phải đúng của những người đã chọn: server tráo ví là giao việc cho người khác trên chain.
  const selectedWallets = selectedMembers.map(member => member.wallet.toLowerCase()).sort();
  const returnedWallets = [...createTaskArgs.members].map(wallet => wallet.toLowerCase()).sort();
  if (selectedWallets.join() !== returnedWallets.join()) return false;
  const submitter = selectedMembers.find(member => member.id === body.submitterId);
  if (createTaskArgs.submitter.toLowerCase() !== submitter?.wallet.toLowerCase()) return false;
  if (createTaskArgs.deadline !== body.deadline || createTaskArgs.classification !== body.classification)
    return false;

  const expectedHash = await computeFormHash({
    encTitle: body.encTitle,
    encDescription: body.encDescription,
    attachmentHashes,
    classification: body.classification,
    deadlineSeconds: body.deadline,
    memberWallets: createTaskArgs.members,
    submitterWallet: createTaskArgs.submitter,
  });
  return expectedHash === createResponse.formHash && expectedHash === createTaskArgs.formHash;
}
