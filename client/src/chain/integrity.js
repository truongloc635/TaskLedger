// Kiểm toàn vẹn (M07-R10, US-21): so bản mã server đưa cho mình với hash đã ghi trên blockchain.
//
// Vì sao trình duyệt tự đọc NODE (JsonRpcProvider tới 127.0.0.1:8545) mà không hỏi server: nếu hỏi
// server "hash trên chain là gì" thì kẻ sửa được server sửa luôn được câu trả lời. Đọc thẳng node và tự
// tính hash bằng cùng công thức (shared/taskHashes.js) thì server không thể nói dối.
//
// Có gì để so:
//   - Form giao: formHash trong giao dịch createTask (đọc input của giao dịch: thành viên, người nộp,
//     cấp mật, hạn chót) so với hash tự tính từ encTitle, encDescription và sha256 của từng file tải về.
//   - Lý do (không làm được, làm lại): sha256(ct + iv) phải có trong các sự kiện Feedback/Rework.
//   - Bài nộp: submissionHash tự tính phải đúng dataHash của sự kiện Submit trong đúng giao dịch.
import { Contract, Interface, JsonRpcProvider } from 'ethers';
import {
  CHAIN_ACTIONS,
  computeFormHash,
  computeReasonHash,
  computeSubmissionHash,
  sha256Hex,
} from '@taskledger/shared';
import { api } from '../api/client.js';
import { contractInfo, HARDHAT_RPC_URL } from './wallet.js';

const contractInterface = new Interface(contractInfo.abi);
let readOnlyProvider = null;

/** Provider chỉ đọc, nối thẳng node Hardhat (không qua server: server bị chiếm cũng không giả được). */
function getReadOnlyProvider() {
  readOnlyProvider ??= new JsonRpcProvider(HARDHAT_RPC_URL, 31337, { staticNetwork: true });
  return readOnlyProvider;
}

/**
 * Các sự kiện TaskEvent của một nhiệm vụ, đọc từ node.
 * @returns {Promise<Array<{ action: string, actor: string, dataHash: string, txHash: string, block: number }>>}
 */
export async function readTaskEventsFromNode(chainTaskId, provider = getReadOnlyProvider()) {
  const contract = new Contract(contractInfo.address, contractInfo.abi, provider);
  const eventLogs = await contract.queryFilter(
    contract.filters.TaskEvent(chainTaskId),
    contractInfo.deployBlock ?? 0,
    'latest',
  );
  return eventLogs.map(eventLog => ({
    action: CHAIN_ACTIONS[Number(eventLog.args.action)],
    actor: eventLog.args.actor.toLowerCase(),
    dataHash: eventLog.args.dataHash,
    txHash: eventLog.transactionHash,
    block: eventLog.blockNumber,
  }));
}

/** sha256 của bản mã file, tự tính sau khi tải về (không tin cột sha256 server trả). */
async function hashDownloadedAttachment(attachment) {
  const { data } = await api.get(`/attachments/${attachment.id}`, { responseType: 'arraybuffer' });
  return sha256Hex(new Uint8Array(data));
}

/**
 * Kiểm form giao. Trả { ok, message }.
 * @param {object} task chi tiết nhiệm vụ từ GET /tasks/:id
 */
export async function verifyTaskForm(task, { provider = getReadOnlyProvider(), events } = {}) {
  const taskEvents = events ?? (await readTaskEventsFromNode(task.chainTaskId, provider));
  const createEvent = taskEvents.find(taskEvent => taskEvent.action === 'Create');
  if (!createEvent) return { ok: false, message: 'Không thấy sự kiện giao nhiệm vụ trên blockchain.' };

  // Tham số createTask nằm trong input của chính giao dịch đó trên chain.
  const transaction = await provider.getTransaction(createEvent.txHash);
  const decodedCall = contractInterface.parseTransaction({ data: transaction.data });
  const [, classification, memberWallets, submitterWallet, deadline] = decodedCall.args;

  const attachmentHashes = [];
  for (const attachment of task.attachments ?? [])
    attachmentHashes.push(await hashDownloadedAttachment(attachment));

  const recomputedHash = await computeFormHash({
    encTitle: task.encTitle,
    encDescription: task.encDescription,
    attachmentHashes,
    classification: Number(classification),
    deadlineSeconds: Number(deadline),
    memberWallets: [...memberWallets],
    submitterWallet,
  });
  return recomputedHash === createEvent.dataHash
    ? { ok: true, message: 'Toàn vẹn: hash khớp với blockchain.' }
    : { ok: false, message: 'Đã bị thay đổi: hash không khớp với blockchain.' };
}

/** Kiểm một lý do (feedback hoặc yêu cầu làm lại) có đúng hash trên chain. */
export async function verifyReason(encReason, events) {
  const reasonHash = await computeReasonHash(encReason);
  const isOnChain = events.some(
    taskEvent =>
      (taskEvent.action === 'Feedback' || taskEvent.action === 'Rework') && taskEvent.dataHash === reasonHash,
  );
  return isOnChain
    ? { ok: true, message: 'Toàn vẹn: hash khớp với blockchain.' }
    : { ok: false, message: 'Đã bị thay đổi: hash không khớp với blockchain.' };
}

/** Kiểm một bài nộp: submissionHash tự tính phải là dataHash của sự kiện Submit trong đúng giao dịch. */
export async function verifySubmission(submission, chainTaskId, events) {
  const attachmentHashes = [];
  for (const attachment of submission.attachments ?? [])
    attachmentHashes.push(await hashDownloadedAttachment(attachment));
  const recomputedHash = await computeSubmissionHash({
    chainTaskId,
    version: submission.version,
    encContent: submission.encContent,
    attachmentHashes,
  });
  const submitEvent = events.find(
    taskEvent =>
      taskEvent.action === 'Submit' && taskEvent.txHash.toLowerCase() === submission.txHash?.toLowerCase(),
  );
  return submitEvent && submitEvent.dataHash === recomputedHash
    ? { ok: true, message: 'Toàn vẹn: hash khớp với blockchain.' }
    : { ok: false, message: 'Đã bị thay đổi: hash không khớp với blockchain.' };
}
