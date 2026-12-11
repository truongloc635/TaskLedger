// Hộp thoại nhập lý do (M07-R01): báo không thực hiện được (T3), yêu cầu làm lại (T5), hủy (T7).
// Lý do 10 đến 1000 ký tự như bản mẫu. Màn hình gọi nó tự mã hóa lý do trước khi gửi.
import { useState } from 'react';
import { Modal } from './Modal.jsx';

export const REASON_MIN_LENGTH = 10;
export const REASON_MAX_LENGTH = 1000;

export function ReasonModal({
  title,
  intro,
  label,
  confirmText,
  danger = false,
  busy = false,
  onClose,
  onConfirm,
}) {
  const [reasonText, setReasonText] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const trimmedLength = reasonText.trim().length;

  const handleConfirm = () => {
    if (trimmedLength < REASON_MIN_LENGTH || trimmedLength > REASON_MAX_LENGTH) {
      setErrorMessage(
        `Cần từ ${REASON_MIN_LENGTH} đến ${REASON_MAX_LENGTH} ký tự (hiện có ${trimmedLength}).`,
      );
      return;
    }
    onConfirm(reasonText.trim());
  };

  return (
    <Modal title={title} onClose={busy ? undefined : onClose}>
      {intro && <p className="muted">{intro}</p>}
      <label className="f" htmlFor="reason-text">
        {label} <span className="req">*</span>
      </label>
      <textarea
        id="reason-text"
        value={reasonText}
        autoFocus
        aria-invalid={Boolean(errorMessage)}
        aria-describedby="reason-error"
        onChange={event => {
          setReasonText(event.target.value);
          setErrorMessage('');
        }}
      />
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <span className="err" id="reason-error" role="alert">
          {errorMessage}
        </span>
        <span className="small muted">
          {trimmedLength}/{REASON_MAX_LENGTH}
        </span>
      </div>
      <div className="note lock" style={{ marginTop: 10 }}>
        Lý do được mã hóa bằng khóa nhiệm vụ; chỉ hash của bản mã được ghi lên blockchain.
      </div>
      <div className="acts">
        <button type="button" className="btn ghost" onClick={onClose} disabled={busy}>
          Quay lại
        </button>
        <button
          type="button"
          className={'btn ' + (danger ? 'danger' : '')}
          onClick={handleConfirm}
          disabled={busy}
        >
          {confirmText}
        </button>
      </div>
    </Modal>
  );
}
