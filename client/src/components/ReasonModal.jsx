// Hộp thoại nhập lý do (M07-R01): báo không thực hiện được (T3), yêu cầu làm lại (T5), hủy (T7).
// Lý do 10 đến 1000 ký tự như bản mẫu. Màn hình gọi nó tự mã hóa lý do trước khi gửi.
import { useState } from 'react';
import { Modal, ModalActions } from './Modal.jsx';
import { Notice } from './Notice.jsx';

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
    <Modal
      title={title}
      onClose={busy ? undefined : onClose}
      icon={danger ? 'block' : 'rate_review'}
      iconTone={danger ? 'crimson' : 'amber'}
    >
      {intro && <p className="field-hint">{intro}</p>}
      <div className="flex flex-col gap-xs">
        <div className="flex items-center justify-between gap-sm">
          <label className="field-label" htmlFor="reason-text">
            {label} <span className="text-crimson">*</span>
          </label>
          <span className="font-label text-label-sm tabular-nums text-on-surface-secondary">
            {trimmedLength}/{REASON_MAX_LENGTH}
          </span>
        </div>
        <textarea
          id="reason-text"
          className="textarea-field min-h-[120px]"
          value={reasonText}
          autoFocus
          aria-invalid={Boolean(errorMessage)}
          aria-describedby="reason-error"
          onChange={event => {
            setReasonText(event.target.value);
            setErrorMessage('');
          }}
        />
        <span className="field-error" id="reason-error" role="alert">
          {errorMessage}
        </span>
      </div>
      <Notice tone="lock">
        Lý do được mã hóa bằng khóa nhiệm vụ; chỉ hash của bản mã được ghi vào nhật ký.
      </Notice>
      <ModalActions>
        <button type="button" className="btn-secondary btn-sm" onClick={onClose} disabled={busy}>
          Quay lại
        </button>
        <button
          type="button"
          className={`${danger ? 'btn-danger' : 'btn-primary'} btn-sm`}
          onClick={handleConfirm}
          disabled={busy}
        >
          {confirmText}
        </button>
      </ModalActions>
    </Modal>
  );
}
