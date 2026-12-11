// Luồng 4 bước của MỌI hành động ghi blockchain (M07-R06, mục 8 tài liệu thiết kế):
//   1. prepare  gọi REST chuẩn bị: mã hóa, lưu bản mã, server tính hash và trả tham số gọi contract
//   2. sign     MetaMask ký và gửi giao dịch
//   3. mine     chờ giao dịch vào block
//   4. confirm  gửi txHash tới POST /tasks/:id/confirm-tx; server tự đọc receipt và đổi trạng thái
// Bước 5 (giao diện cập nhật khi nhận task.updated qua WebSocket) do màn hình lo.
//
// Vì sao server không tự gửi giao dịch: hành động phải do CHÍNH người dùng ký bằng ví của mình thì
// blockchain mới chứng minh được "ai đã làm gì". Server chỉ lưu bản mã và xác minh lại.
import { api, apiErrorMessage } from '../api/client.js';
import {
  getSigner,
  taskLedgerWithSigner,
  translateChainError,
  isUserRejection,
  ChainError,
} from './wallet.js';

/**
 * @param {{
 *   expectedWallet: string,
 *   action: 'Create'|'Accept'|'Feedback'|'Submit'|'Rework'|'Complete'|'Cancel',
 *   prepare: () => Promise<{ taskId: string, method: string, args: any[] }>,
 *   onStep?: (step: string, details?: object) => void,
 *   dependencies?: { getSigner, taskLedgerWithSigner, api } // test thay bằng bản giả
 * }} options
 * @returns {Promise<{ txHash: string, confirmation: object }>}
 */
export async function runChainAction({
  expectedWallet,
  action,
  prepare,
  onStep = () => {},
  dependencies = {},
}) {
  const signerFactory = dependencies.getSigner ?? getSigner;
  const contractFactory = dependencies.taskLedgerWithSigner ?? taskLedgerWithSigner;
  const apiClient = dependencies.api ?? api;

  // Kiểm ví và mạng TRƯỚC khi lưu gì lên server: sai ví thì dừng sớm, không để lại bản ghi thừa.
  let signer;
  try {
    signer = await signerFactory(expectedWallet);
  } catch (error) {
    throw new ChainError('SIGNER', translateChainError(error));
  }

  onStep('prepare');
  let prepared;
  try {
    prepared = await prepare();
  } catch (error) {
    throw new ChainError('PREPARE', error instanceof ChainError ? error.message : apiErrorMessage(error));
  }

  onStep('sign', { method: prepared.method, args: prepared.args });
  let transaction;
  try {
    transaction = await contractFactory(signer)[prepared.method](...prepared.args);
  } catch (error) {
    // Từ chối trong MetaMask: chưa có gì trên chain. Bản mã đã lưu ở bước 1 (nếu có) vẫn ở trạng thái chờ;
    // với form giao, job của M04 tự xóa nhiệm vụ PENDING_CHAIN sau 15 phút.
    throw new ChainError(isUserRejection(error) ? 'REJECTED' : 'SEND', translateChainError(error));
  }

  onStep('mine', { txHash: transaction.hash });
  const receipt = await transaction.wait();
  if (receipt.status !== 1) throw new ChainError('REVERTED', 'Giao dịch bị blockchain từ chối (revert).');

  onStep('confirm', { txHash: transaction.hash });
  try {
    const { data: confirmation } = await apiClient.post(`/tasks/${prepared.taskId}/confirm-tx`, {
      txHash: transaction.hash,
      action,
    });
    return { txHash: transaction.hash, confirmation };
  } catch (error) {
    // Giao dịch ĐÃ nằm trên chain: không được báo "thất bại" khiến người dùng ký lại lần nữa. Listener
    // của server (M04) sẽ tự nhận sự kiện này trong vài giây.
    throw new ChainError(
      'CONFIRM',
      `Giao dịch đã ghi lên blockchain, nhưng server chưa xác nhận được (${apiErrorMessage(error)}). ` +
        'Đừng ký lại: server sẽ tự cập nhật trong giây lát.',
    );
  }
}
