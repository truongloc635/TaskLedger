// SC07 Form giao nhiệm vụ (M07-R07, US-04). Chỉ Lãnh đạo.
//
// Khi bấm "Giao nhiệm vụ", theo đúng 4 bước (useChainAction):
//   1. Trình duyệt sinh khóa nhiệm vụ, mã hóa tiêu đề, mô tả, từng file; bọc khóa cho Lãnh đạo và từng
//      thành viên; POST /tasks. Server lưu bản mã ở trạng thái PENDING_CHAIN, trả formHash.
//      Trình duyệt TỰ tính lại formHash, khớp mới cho ký.
//   2. Lãnh đạo bấm Ký, trình duyệt ký createTask bằng ví của Lãnh đạo (formHash, cấp mật, ví thành viên, ví người nộp, hạn chót).
//   3. Chờ block.  4. Gửi txHash cho server: server đọc receipt, đổi sang ASSIGNED.
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, apiErrorMessage } from '../api/client.js';
import { useSession } from '../session.jsx';
import { useChainAction } from '../chain/useChainAction.jsx';
import { ChainError } from '../chain/wallet.js';
import { Stamp } from '../components/Badges.jsx';
import { FilePick } from '../components/FilePick.jsx';
import { CLEARANCE_LABEL, shorten } from '../labels.js';
import { buildCreateTaskBody, verifyFormHash } from '../tasks/taskCrypto.js';
import {
  validateAssignForm,
  localInputToSeconds,
  toLocalInputValue,
  TITLE_MAX,
  DESCRIPTION_MAX,
  MEMBERS_MAX,
  countCharacters,
} from '../tasks/formValidation.js';

const TWO_DAYS_MS = 2 * 24 * 60 * 60 * 1000;

/** Phần form thuần (không gọi mạng) để test component riêng được. */
export function AssignTaskForm({ leader, allStaff, isStaffLoading, onSubmit, onCancel, isBusy }) {
  const [values, setValues] = useState({
    title: '',
    description: '',
    classification: 1,
    memberIds: [],
    submitterId: '',
    deadlineLocal: toLocalInputValue(Date.now() + TWO_DAYS_MS),
    files: [],
  });
  const [errors, setErrors] = useState({});
  // Chỉ người đủ cấp mật của nhiệm vụ đang chọn (R-ACL-01). Server vẫn kiểm lại khi POST /tasks.
  const staffList = allStaff.filter(staff => staff.clearance >= values.classification);

  const setField = (fieldName, value) => {
    setValues(current => ({ ...current, [fieldName]: value }));
    setErrors(current => ({ ...current, [fieldName]: '' }));
  };

  // Đổi cấp mật: bỏ chọn hết, vì có thể có người không còn đủ cấp.
  const changeClassification = newClassification =>
    setValues(current => ({ ...current, classification: newClassification, memberIds: [], submitterId: '' }));

  const toggleMember = staffId =>
    setValues(current => {
      const memberIds = current.memberIds.includes(staffId)
        ? current.memberIds.filter(memberId => memberId !== staffId)
        : [...current.memberIds, staffId];
      // Chỉ một thành viên thì người đó là người nộp; người nộp bị bỏ chọn thì xóa lựa chọn.
      let submitterId = memberIds.includes(current.submitterId) ? current.submitterId : '';
      if (memberIds.length === 1) submitterId = memberIds[0];
      return { ...current, memberIds, submitterId };
    });

  const submit = event => {
    event.preventDefault();
    const formErrors = validateAssignForm(values, { leaderClearance: leader.clearance });
    setErrors(formErrors);
    if (Object.keys(formErrors).length) {
      // Đưa con trỏ tới ô lỗi đầu tiên để người dùng bàn phím, đọc màn hình biết lỗi ở đâu (R12).
      document.querySelector('[aria-invalid="true"]')?.focus();
      return;
    }
    onSubmit({
      title: values.title.trim(),
      description: values.description.trim(),
      classification: values.classification,
      deadlineSeconds: localInputToSeconds(values.deadlineLocal),
      members: staffList.filter(staff => values.memberIds.includes(staff.id)),
      submitterId: values.submitterId,
      files: values.files,
    });
  };

  const nameOf = staffId => staffList.find(staff => staff.id === staffId)?.displayName ?? staffId;

  return (
    <form onSubmit={submit} noValidate style={{ maxWidth: 760 }} aria-label="Giao nhiệm vụ">
      <div className="card">
        <label className="f" htmlFor="assign-title">
          Tiêu đề <span className="req">*</span>
        </label>
        <input
          id="assign-title"
          value={values.title}
          onChange={event => setField('title', event.target.value)}
          maxLength={TITLE_MAX}
          aria-invalid={Boolean(errors.title)}
          aria-describedby="assign-title-error"
        />
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <span className="err" id="assign-title-error">
            {errors.title}
          </span>
          <span className="small muted">
            {countCharacters(values.title)}/{TITLE_MAX}
          </span>
        </div>

        <label className="f" htmlFor="assign-description">
          Mô tả <span className="req">*</span>
        </label>
        <textarea
          id="assign-description"
          value={values.description}
          onChange={event => setField('description', event.target.value)}
          style={{ minHeight: 150 }}
          aria-invalid={Boolean(errors.description)}
          aria-describedby="assign-description-error"
        />
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <span className="err" id="assign-description-error">
            {errors.description}
          </span>
          <span className="small muted">
            {countCharacters(values.description)}/{DESCRIPTION_MAX}
          </span>
        </div>

        <div className="two">
          <div>
            <label className="f" htmlFor="assign-classification">
              Cấp mật <span className="req">*</span>
            </label>
            <select
              id="assign-classification"
              value={values.classification}
              onChange={event => changeClassification(Number(event.target.value))}
            >
              {[1, 2, 3]
                .filter(level => level <= leader.clearance)
                .map(level => (
                  <option key={level} value={level}>
                    {CLEARANCE_LABEL[level]}
                  </option>
                ))}
            </select>
            <div className="small muted" style={{ marginTop: 4 }}>
              Tối đa bằng cấp của bạn: {CLEARANCE_LABEL[leader.clearance]}.
            </div>
          </div>
          <div>
            <label className="f" htmlFor="assign-deadline">
              Hạn chót <span className="req">*</span>
            </label>
            <input
              id="assign-deadline"
              type="datetime-local"
              value={values.deadlineLocal}
              onChange={event => setField('deadlineLocal', event.target.value)}
              aria-invalid={Boolean(errors.deadline)}
              aria-describedby="assign-deadline-error"
            />
            <div className="err" id="assign-deadline-error">
              {errors.deadline}
            </div>
          </div>
        </div>

        <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
          <legend className="f">
            Thành viên <span className="req">*</span>{' '}
            <span className="muted small">
              ({values.memberIds.length}/{MEMBERS_MAX})
            </span>
          </legend>
          <p className="small muted" style={{ margin: '0 0 6px' }}>
            Chỉ hiện Nhân viên đang hoạt động, đã liên kết ví, đã tạo khóa mã hóa và có cấp mật từ{' '}
            {CLEARANCE_LABEL[values.classification]} trở lên.
          </p>
          <div className="tablebox">
            <table>
              <tbody>
                {staffList.map(staff => (
                  <tr key={staff.id}>
                    <td style={{ width: 40 }}>
                      <input
                        type="checkbox"
                        id={`assign-member-${staff.id}`}
                        checked={values.memberIds.includes(staff.id)}
                        onChange={() => toggleMember(staff.id)}
                        disabled={
                          !values.memberIds.includes(staff.id) && values.memberIds.length >= MEMBERS_MAX
                        }
                      />
                    </td>
                    <td>
                      <label htmlFor={`assign-member-${staff.id}`}>{staff.displayName}</label>
                    </td>
                    <td>
                      <Stamp level={staff.clearance} />
                    </td>
                    <td className="small muted mono">{shorten(staff.wallet)}</td>
                  </tr>
                ))}
                {staffList.length === 0 && (
                  <tr>
                    <td className="muted" style={{ padding: 16 }}>
                      {isStaffLoading ? 'Đang tải danh sách…' : 'Không có Nhân viên nào đủ điều kiện.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <div className="err" role={errors.members ? 'alert' : undefined}>
            {errors.members}
          </div>
        </fieldset>

        <label className="f" htmlFor="assign-submitter">
          Người nộp <span className="req">*</span>
        </label>
        <select
          id="assign-submitter"
          value={values.submitterId}
          onChange={event => setField('submitterId', event.target.value)}
          aria-invalid={Boolean(errors.submitter)}
          aria-describedby="assign-submitter-error"
        >
          <option value="">Chọn trong số thành viên…</option>
          {values.memberIds.map(memberId => (
            <option key={memberId} value={memberId}>
              {nameOf(memberId)}
            </option>
          ))}
        </select>
        <div className="small muted" style={{ marginTop: 4 }}>
          Chỉ người này được nhận nhiệm vụ và nộp kết quả.
        </div>
        <div className="err" id="assign-submitter-error">
          {errors.submitter}
        </div>

        <label className="f" htmlFor="assign-files">
          File đính kèm
        </label>
        <FilePick
          id="assign-files"
          files={values.files}
          onChange={files => setField('files', files)}
          errorMessage={errors.files}
        />

        <div className="note lock" style={{ marginTop: 16 }}>
          Khi bấm Giao: trình duyệt sinh khóa nhiệm vụ AES-256, mã hóa tiêu đề, mô tả và file, bọc khóa cho{' '}
          {values.memberIds.length + 1} người (bạn và {values.memberIds.length} thành viên), rồi hỏi bạn ký
          createTask bằng ví của mình.
        </div>
        <div className="row" style={{ justifyContent: 'flex-end', marginTop: 16 }}>
          <button type="button" className="btn ghost" onClick={onCancel}>
            Hủy bỏ
          </button>
          <button className="btn danger" disabled={isBusy}>
            Giao nhiệm vụ
          </button>
        </div>
      </div>
    </form>
  );
}

export function AssignTaskPage() {
  const { user } = useSession();
  const navigate = useNavigate();
  const { startChainAction, chainActionModal, isChainActionRunning } = useChainAction();
  const [staffList, setStaffList] = useState([]);
  const [isStaffLoading, setIsStaffLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  // Tải TẤT CẢ Nhân viên có cấp từ 1 trở lên một lần; lọc theo cấp mật ngay trong form. Server vẫn
  // kiểm lại cấp của từng thành viên khi POST /tasks (R-ACL-03).
  useEffect(() => {
    api
      .get('/users/staff', { params: { minClearance: 1 } })
      .then(({ data }) => setStaffList(data.items))
      .catch(error => setLoadError(apiErrorMessage(error)))
      .finally(() => setIsStaffLoading(false));
  }, []);

  const assignTask = async form => {
    let createdTaskId = null;
    const result = await startChainAction({
      title: 'Giao nhiệm vụ',
      action: 'Create',
      successMessage: 'Đã giao nhiệm vụ và ghi lên blockchain.',
      prepare: async () => {
        const { data: myKeys } = await api.get('/me/keys');
        const { body, attachmentHashes } = await buildCreateTaskBody(form, {
          id: user.id,
          publicKey: myKeys.publicKey,
        });
        const { data: createResponse } = await api.post('/tasks', body);
        createdTaskId = createResponse.id;
        if (!(await verifyFormHash(body, attachmentHashes, createResponse, form.members))) {
          throw new ChainError(
            'HASH_MISMATCH',
            'Dữ liệu server trả về không khớp với form bạn gửi. Đã dừng, không ký giao dịch.',
          );
        }
        const createArgs = createResponse.createTaskArgs;
        return {
          taskId: createResponse.id,
          method: 'createTask',
          args: [
            createArgs.formHash,
            createArgs.classification,
            createArgs.members,
            createArgs.submitter,
            createArgs.deadline,
          ],
        };
      },
    });
    if (result) navigate(`/nhiem-vu/${createdTaskId}`, { replace: true });
  };

  return (
    <>
      <div className="head">
        <div>
          <h1>Giao nhiệm vụ</h1>
          <div className="muted">Form dùng chung toàn hệ thống (mục 5.2).</div>
        </div>
      </div>
      {loadError && (
        <div className="note bad" role="alert" style={{ marginBottom: 12 }}>
          {loadError}
        </div>
      )}
      <AssignTaskForm
        leader={user}
        allStaff={staffList}
        isStaffLoading={isStaffLoading}
        onSubmit={assignTask}
        onCancel={() => navigate('/nhiem-vu')}
        isBusy={isChainActionRunning}
      />
      {chainActionModal}
    </>
  );
}
