// Hộp thoại theo dõi một hành động ghi blockchain (M07-R01, R06).
//
// Mọi hành động đổi trạng thái đi đúng 4 bước (mục 8 tài liệu thiết kế). Người dùng phải thấy đang ở
// bước nào: ký xong mà chưa thấy trạng thái đổi là bình thường (đang chờ block, chờ server xác nhận),
// không phải lỗi, và không được bấm lại (bấm lại là ký thêm một giao dịch nữa).
//
// M07 GĐ13: hộp thoại này thay cửa sổ MetaMask. Ở bước "sign" nó hiện hàm, tham số và hai nút
// Ký / Từ chối; giao dịch chỉ được ký khi người dùng tự bấm Ký.
import { Modal } from './Modal.jsx';
import { shorten } from '../labels.js';

export const TX_STEPS = [
  { key: 'prepare', label: 'Mã hóa và lưu bản mã lên server' },
  { key: 'sign', label: 'Bạn kiểm tra và ký giao dịch bằng ví của mình' },
  { key: 'mine', label: 'Chờ xác nhận block' },
  { key: 'confirm', label: 'Server đối chiếu giao dịch với dữ liệu đã lưu' },
];

/**
 * @param {{ title: string, currentStep: string, contractCall?: { functionName: string, params: [string, any][] },
 *           errorMessage?: string, isDone?: boolean, isAwaitingApproval?: boolean,
 *           onApprove?: () => void, onReject?: () => void, onClose: () => void }} props
 */
export function ConfirmTxModal({
  title,
  currentStep,
  contractCall,
  errorMessage,
  isDone = false,
  isAwaitingApproval = false,
  onApprove,
  onReject,
  onClose,
}) {
  const currentIndex = TX_STEPS.findIndex(step => step.key === currentStep);
  const isFinished = isDone || Boolean(errorMessage);

  return (
    // Đang chạy thì không cho đóng bằng Esc hay bấm ra ngoài: đóng giữa chừng dễ làm người dùng ký lại.
    <Modal title={title} hideTitle onClose={isFinished ? onClose : undefined} className="mm">
      <div className="mmh">
        <span>Ký giao dịch blockchain</span>
        <span className="small">Hardhat · 31337</span>
      </div>
      <div className="mmb">
        <h3>{title}</h3>
        {contractCall && (
          <dl className="kv" style={{ marginBottom: 8 }}>
            <dt>Hàm</dt>
            <dd className="mono">{contractCall.functionName}</dd>
            {contractCall.params.map(([paramName, paramValue]) => (
              <div key={paramName} style={{ display: 'contents' }}>
                <dt>{paramName}</dt>
                <dd className="mono">
                  {String(paramValue).length > 24 ? shorten(String(paramValue), 10, 6) : String(paramValue)}
                </dd>
              </div>
            ))}
            <dt>Phí gas</dt>
            <dd>0 ETH (mạng thử nghiệm)</dd>
          </dl>
        )}
        <ol className="steps" aria-live="polite">
          {TX_STEPS.map((step, stepIndex) => {
            const stepState =
              isDone || stepIndex < currentIndex ? 'done' : stepIndex === currentIndex ? 'now' : '';
            return (
              <li
                key={step.key}
                className={stepState}
                aria-current={stepState === 'now' ? 'step' : undefined}
              >
                {step.label}
              </li>
            );
          })}
        </ol>
        {errorMessage && (
          <div className="note bad" role="alert" style={{ marginTop: 12 }}>
            {errorMessage}
          </div>
        )}
        {isDone && (
          <div className="note lock" style={{ marginTop: 12 }}>
            Đã ghi lên blockchain và server đã xác nhận.
          </div>
        )}
        {isAwaitingApproval ? (
          <>
            <div className="note warn" style={{ marginTop: 12 }}>
              Bấm Ký là bạn xác nhận hành động này bằng ví của mình. Chữ ký được ghi vĩnh viễn trên
              blockchain, không ai sửa hay xóa được.
            </div>
            <div className="acts" style={{ marginTop: 16 }}>
              <button type="button" className="btn ghost" onClick={onReject}>
                Từ chối
              </button>
              <button type="button" className="btn" onClick={onApprove} autoFocus>
                Ký giao dịch
              </button>
            </div>
          </>
        ) : (
          <div className="acts" style={{ marginTop: 16 }}>
            <button type="button" className="btn" onClick={onClose} disabled={!isFinished}>
              {isFinished ? 'Đóng' : currentStep === 'mine' ? 'Chờ xác nhận block…' : 'Đang xử lý…'}
            </button>
          </div>
        )}
      </div>
    </Modal>
  );
}
