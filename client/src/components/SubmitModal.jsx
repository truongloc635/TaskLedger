// SC09 Hộp nộp kết quả (M07-R07, mục 5.3). Chỉ kiểm form và trả dữ liệu cho màn hình chi tiết; việc
// mã hóa, upload, gọi API do màn hình chi tiết làm qua useTaskAction.
import { useState } from 'react';
import { Modal, ModalActions } from './Modal.jsx';
import { Icon } from './Icon.jsx';
import { FilePick } from './FilePick.jsx';
import {
  validateSubmitForm,
  countCharacters,
  SUBMISSION_MAX,
  SUBMISSION_NOTE_MAX,
} from '../tasks/formValidation.js';

/**
 * @param {{ leaderName: string, leaderKeyFingerprint: string, onClose: () => void,
 *           onConfirm: (values: { content: string, note: string, files: File[] }) => void }} props
 */
export function SubmitModal({ leaderName, leaderKeyFingerprint, onClose, onConfirm }) {
  const [content, setContent] = useState('');
  const [note, setNote] = useState('');
  const [files, setFiles] = useState([]);
  const [errors, setErrors] = useState({});

  const confirm = () => {
    const formErrors = validateSubmitForm({ content, note, files });
    setErrors(formErrors);
    if (Object.keys(formErrors).length === 0)
      onConfirm({ content: content.trim(), note: note.trim(), files });
  };

  return (
    <Modal title="Nộp kết quả" onClose={onClose} wide icon="upload_file" iconTone="sky">
      <p className="field-hint">Form nộp dùng chung toàn hệ thống (mục 5.3).</p>
      <div className="flex flex-col gap-xs">
        <div className="flex items-center justify-between gap-sm">
          <label className="field-label" htmlFor="submit-content">
            Nội dung báo cáo <span className="text-crimson">*</span>
          </label>
          <span className="font-label text-label-sm tabular-nums text-on-surface-secondary">
            {countCharacters(content)}/{SUBMISSION_MAX}
          </span>
        </div>
        <textarea
          id="submit-content"
          className="textarea-field min-h-[170px]"
          value={content}
          onChange={event => {
            setContent(event.target.value);
            setErrors(current => ({ ...current, content: '' }));
          }}
          aria-invalid={Boolean(errors.content)}
          aria-describedby="submit-content-error"
          autoFocus
        />
        <span className="field-error" id="submit-content-error">
          {errors.content}
        </span>
      </div>

      <div className="flex flex-col gap-xs">
        <label className="field-label" htmlFor="submit-files">
          File đính kèm
        </label>
        <FilePick id="submit-files" files={files} onChange={setFiles} errorMessage={errors.files} />
      </div>

      <div className="flex flex-col gap-xs">
        <label className="field-label" htmlFor="submit-note">
          Ghi chú
        </label>
        <input
          id="submit-note"
          className="input-field px-md"
          value={note}
          onChange={event => setNote(event.target.value)}
          maxLength={SUBMISSION_NOTE_MAX + 50}
          aria-invalid={Boolean(errors.note)}
          aria-describedby="submit-note-error"
        />
        <span className="field-error" id="submit-note-error">
          {errors.note}
        </span>
      </div>

      <div className="flex flex-col gap-sm rounded-md border border-amber-border bg-amber-surface p-md">
        <p className="font-body text-body-sm text-amber-dark">
          Bài nộp được mã hóa bằng khóa công khai của {leaderName}. Sau khi nộp, bạn sẽ không xem lại được nội
          dung.
        </p>
        {/* Đối chiếu trực tiếp với Lãnh đạo: khớp thì chắc chắn server không tráo khóa (mục 9.6). */}
        <div className="flex flex-wrap items-center gap-xs rounded border border-amber-border bg-surface px-sm py-xs font-mono text-mono-sm text-on-surface">
          Dấu vân tay khóa của Lãnh đạo: <span>{leaderKeyFingerprint || 'đang tính…'}</span>
        </div>
      </div>
      <ModalActions>
        <button type="button" className="btn-secondary btn-sm" onClick={onClose}>
          Quay lại
        </button>
        <button type="button" className="btn-primary btn-sm" onClick={confirm}>
          <Icon name="lock" className="text-body-md" />
          Nộp bài
        </button>
      </ModalActions>
    </Modal>
  );
}
