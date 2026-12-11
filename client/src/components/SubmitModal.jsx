// SC09 Hộp nộp kết quả (M07-R07, mục 5.3). Chỉ kiểm form và trả dữ liệu cho màn hình chi tiết; việc
// mã hóa, upload, ký giao dịch do màn hình chi tiết làm qua useChainAction.
import { useState } from 'react';
import { Modal } from './Modal.jsx';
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
    <Modal title="Nộp kết quả" onClose={onClose} wide>
      <p className="muted small">Form nộp dùng chung toàn hệ thống (mục 5.3).</p>
      <label className="f" htmlFor="submit-content">
        Nội dung báo cáo <span className="req">*</span>
      </label>
      <textarea
        id="submit-content"
        value={content}
        onChange={event => {
          setContent(event.target.value);
          setErrors(current => ({ ...current, content: '' }));
        }}
        style={{ minHeight: 170 }}
        aria-invalid={Boolean(errors.content)}
        aria-describedby="submit-content-error"
        autoFocus
      />
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <span className="err" id="submit-content-error">
          {errors.content}
        </span>
        <span className="small muted">
          {countCharacters(content)}/{SUBMISSION_MAX}
        </span>
      </div>

      <label className="f" htmlFor="submit-files">
        File đính kèm
      </label>
      <FilePick id="submit-files" files={files} onChange={setFiles} errorMessage={errors.files} />

      <label className="f" htmlFor="submit-note">
        Ghi chú
      </label>
      <input
        id="submit-note"
        value={note}
        onChange={event => setNote(event.target.value)}
        maxLength={SUBMISSION_NOTE_MAX + 50}
        aria-invalid={Boolean(errors.note)}
        aria-describedby="submit-note-error"
      />
      <div className="err" id="submit-note-error">
        {errors.note}
      </div>

      <div className="note warn" style={{ marginTop: 14 }}>
        Bài nộp được mã hóa bằng khóa công khai của {leaderName}. Sau khi nộp, bạn sẽ không xem lại được nội
        dung.
      </div>
      {/* Đối chiếu trực tiếp với Lãnh đạo: khớp thì chắc chắn server không tráo khóa (mục 9.6). */}
      <p className="small muted" style={{ marginTop: 8 }}>
        Dấu vân tay khóa của Lãnh đạo: <span className="mono">{leaderKeyFingerprint || 'đang tính…'}</span>
      </p>
      <div className="acts">
        <button type="button" className="btn ghost" onClick={onClose}>
          Quay lại
        </button>
        <button type="button" className="btn danger" onClick={confirm}>
          Nộp và ký giao dịch
        </button>
      </div>
    </Modal>
  );
}
