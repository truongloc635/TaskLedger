// SC07 Form giao nhiệm vụ (M07-R07, US-04). Chỉ Lãnh đạo. Giao diện 2.0 theo bản mẫu sc_07: form bên
// trái, thẻ "Bảo mật đầu-cuối" kèm nút Giao bên phải.
//
// Khi bấm "Giao nhiệm vụ":
//   1. Trình duyệt sinh khóa nhiệm vụ, mã hóa tiêu đề, mô tả, từng file; bọc khóa cho Lãnh đạo và từng
//      thành viên.
//   2. Tự tính formHash và KÝ bằng khóa ký của Lãnh đạo (A GĐ6).
//   3. POST /tasks kèm chữ ký. Server tự tính lại formHash, kiểm chữ ký, lưu bản mã; nhiệm vụ ở trạng
//      thái ASSIGNED ngay, nhật ký ghi formHash và chữ ký.
//   4. So formHash server trả về với hash mình đã ký: lệch là báo động ngay.
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, apiErrorMessage } from '../api/client.js';
import { useSession } from '../session.jsx';
import { useTaskAction, TaskActionError } from '../tasks/useTaskAction.jsx';
import { Stamp, Avatar } from '../components/Badges.jsx';
import { Icon } from '../components/Icon.jsx';
import { Notice } from '../components/Notice.jsx';
import { FilePick } from '../components/FilePick.jsx';
import { CLEARANCE_LABEL } from '../labels.js';
import { buildCreateTaskBody, computeBodyFormHash, verifyFormHash } from '../tasks/taskCrypto.js';
import { keyStore, signTaskAction } from '../crypto/index.js';
import { saveReceipt } from '../tasks/receipts.js';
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

  const memberCount = values.memberIds.length;

  return (
    <form
      onSubmit={submit}
      noValidate
      aria-label="Giao nhiệm vụ"
      className="grid grid-cols-1 items-start gap-xl lg:grid-cols-12"
    >
      <section className="panel-card flex flex-col gap-lg p-xl lg:col-span-7">
        <FormField
          id="assign-title"
          label="Tiêu đề"
          error={errors.title}
          counter={`${countCharacters(values.title)}/${TITLE_MAX}`}
        >
          <input
            id="assign-title"
            className="input-field px-md"
            value={values.title}
            onChange={event => setField('title', event.target.value)}
            maxLength={TITLE_MAX}
            aria-invalid={Boolean(errors.title)}
            aria-describedby="assign-title-error"
          />
        </FormField>

        <FormField
          id="assign-description"
          label="Mô tả"
          error={errors.description}
          counter={`${countCharacters(values.description)}/${DESCRIPTION_MAX}`}
        >
          <textarea
            id="assign-description"
            className="textarea-field min-h-[150px]"
            value={values.description}
            onChange={event => setField('description', event.target.value)}
            aria-invalid={Boolean(errors.description)}
            aria-describedby="assign-description-error"
          />
        </FormField>

        <div className="grid grid-cols-1 gap-lg md:grid-cols-2">
          <FormField
            id="assign-classification"
            label="Cấp mật"
            hint={`Tối đa bằng cấp của bạn: ${CLEARANCE_LABEL[leader.clearance]}.`}
          >
            <select
              id="assign-classification"
              className="select-field"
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
          </FormField>
          <FormField id="assign-deadline" label="Hạn chót" error={errors.deadline}>
            <input
              id="assign-deadline"
              className="input-field px-md"
              type="datetime-local"
              value={values.deadlineLocal}
              onChange={event => setField('deadlineLocal', event.target.value)}
              aria-invalid={Boolean(errors.deadline)}
              aria-describedby="assign-deadline-error"
            />
          </FormField>
        </div>

        <fieldset className="flex flex-col gap-xs">
          <legend className="field-label mb-xs">
            Thành viên <span className="text-crimson">*</span>{' '}
            <span className="font-label text-label-md text-on-surface-secondary">
              ({memberCount}/{MEMBERS_MAX})
            </span>
          </legend>
          <p className="field-hint">
            Chỉ hiện Nhân viên đang hoạt động, đã tạo khóa mã hóa và có cấp mật từ{' '}
            {CLEARANCE_LABEL[values.classification]} trở lên.
          </p>
          <ul className="max-h-72 divide-y divide-outline overflow-y-auto rounded-sm border border-outline">
            {staffList.map(staff => {
              const isChecked = values.memberIds.includes(staff.id);
              return (
                <li
                  key={staff.id}
                  className={`flex items-center gap-md p-md ${isChecked ? 'bg-emerald-surface' : 'hover:bg-surface-canvas'}`}
                >
                  <input
                    type="checkbox"
                    id={`assign-member-${staff.id}`}
                    className="rounded border-outline-strong text-emerald-dark focus:ring-emerald-dark"
                    checked={isChecked}
                    onChange={() => toggleMember(staff.id)}
                    disabled={!isChecked && memberCount >= MEMBERS_MAX}
                  />
                  <Avatar name={staff.displayName} />
                  {/* Nhãn chỉ chứa đúng tên: trình đọc màn hình đọc "An Mật, hộp chọn", không lẫn chữ cấp mật. */}
                  <label
                    htmlFor={`assign-member-${staff.id}`}
                    className="flex-1 cursor-pointer font-body text-body-sm text-on-surface"
                  >
                    {staff.displayName}
                  </label>
                  <Stamp level={staff.clearance} />
                </li>
              );
            })}
            {staffList.length === 0 && (
              <li className="p-lg text-center font-body text-body-sm text-on-surface-secondary">
                {isStaffLoading ? 'Đang tải danh sách…' : 'Không có Nhân viên nào đủ điều kiện.'}
              </li>
            )}
          </ul>
          <p className="field-error" role={errors.members ? 'alert' : undefined}>
            {errors.members}
          </p>
        </fieldset>

        <FormField
          id="assign-submitter"
          label="Người nộp"
          hint="Chỉ người này được nhận nhiệm vụ và nộp kết quả."
          error={errors.submitter}
        >
          <select
            id="assign-submitter"
            className="select-field"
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
        </FormField>

        <div className="flex flex-col gap-xs">
          <label className="field-label" htmlFor="assign-files">
            File đính kèm
          </label>
          <FilePick
            id="assign-files"
            files={values.files}
            onChange={files => setField('files', files)}
            errorMessage={errors.files}
          />
        </div>
      </section>

      <aside className="panel-card overflow-hidden lg:sticky lg:top-20 lg:col-span-5">
        <header className="flex items-center gap-sm border-b border-emerald-border bg-emerald-surface px-xl py-lg">
          <Icon name="lock" filled className="text-headline-md text-emerald-dark" />
          <h2 className="font-headline text-headline-md text-emerald-dark">Bảo mật đầu-cuối (E2EE)</h2>
        </header>
        <div className="flex flex-col gap-lg p-xl">
          <p className="font-body text-body-sm text-on-surface-secondary">Khi bấm Giao, trình duyệt sẽ:</p>
          <ul className="flex flex-col gap-md font-body text-body-sm text-on-surface">
            <li className="flex items-start gap-sm">
              <Icon name="check_circle" className="shrink-0 text-headline-md text-emerald-dark" />
              <span>
                Sinh khóa nhiệm vụ <strong>AES-256</strong>, mã hóa tiêu đề, mô tả và file
              </span>
            </li>
            <li className="flex items-start gap-sm">
              <Icon name="check_circle" className="shrink-0 text-headline-md text-emerald-dark" />
              <span>
                Bọc khóa cho <strong>{memberCount + 1} người</strong> (bạn và {memberCount} thành viên)
              </span>
            </li>
            <li className="flex items-start gap-sm">
              <Icon name="check_circle" className="shrink-0 text-headline-md text-emerald-dark" />
              <span>
                Tính <code className="rounded bg-surface-subtle px-xs font-mono text-mono-sm">formHash</code>{' '}
                và ký <strong>ECDSA</strong> bằng khóa ký trên thiết bị này
              </span>
            </li>
            <li className="flex items-start gap-sm">
              <Icon name="check_circle" className="shrink-0 text-headline-md text-emerald-dark" />
              <span>
                Server ghi vào nhật ký chỉ-thêm{' '}
                <code className="rounded bg-surface-subtle px-xs font-mono text-mono-sm">task_events</code>
              </span>
            </li>
          </ul>
          <div className="flex flex-col gap-sm border-t border-outline pt-md">
            <button className="btn-primary w-full" disabled={isBusy}>
              Giao nhiệm vụ
            </button>
            <button type="button" className="btn-secondary w-full" onClick={onCancel}>
              Hủy bỏ
            </button>
          </div>
        </div>
      </aside>
    </form>
  );
}

/**
 * Nhãn + ô nhập + dòng lỗi/gợi ý/đếm ký tự. Dòng lỗi có id "{id}-error" để ô nhập trỏ tới bằng
 * aria-describedby: trình đọc màn hình đọc luôn câu lỗi khi người dùng vào ô đó.
 */
function FormField({ id, label, hint, error, counter, children }) {
  return (
    <div className="flex flex-col gap-xs">
      <div className="flex items-center justify-between gap-sm">
        <label className="field-label" htmlFor={id}>
          {label} <span className="text-crimson">*</span>
        </label>
        {counter && (
          <span className="font-label text-label-sm tabular-nums text-on-surface-secondary">{counter}</span>
        )}
      </div>
      {children}
      {hint && <p className="field-hint">{hint}</p>}
      <p className="field-error" id={`${id}-error`}>
        {error}
      </p>
    </div>
  );
}

export function AssignTaskPage() {
  const { user } = useSession();
  const navigate = useNavigate();
  const { runTaskAction, isActionRunning } = useTaskAction();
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
    const result = await runTaskAction({
      successMessage: 'Đã giao nhiệm vụ.',
      perform: async () => {
        const { data: myKeys } = await api.get('/me/keys');
        const { body, attachmentHashes } = await buildCreateTaskBody(form, {
          id: user.id,
          publicKey: myKeys.publicKey,
        });
        if (!keyStore.getSigningKey()) {
          throw new TaskActionError(
            'Tài khoản chưa có khóa ký nên chưa giao được việc. Hãy báo Quản trị viên cấp lại khóa.',
          );
        }
        const signature = await signTaskAction(keyStore.getSigningKey(), {
          taskId: body.id,
          action: 'create',
          actorId: user.id,
          dataHash: await computeBodyFormHash(body, attachmentHashes),
        });
        const { data: createResponse } = await api.post('/tasks', { ...body, signature });
        createdTaskId = createResponse.id;
        saveReceipt(user.id, createResponse.receipt); // A GĐ7: cất biên nhận dòng "giao việc"
        if (!(await verifyFormHash(body, attachmentHashes, createResponse))) {
          // Nhiệm vụ ĐÃ được tạo, nhưng hash trong nhật ký không phải hash của form mình gửi: báo to để
          // Lãnh đạo hủy nhiệm vụ và báo Quản trị viên, không âm thầm bỏ qua.
          throw new TaskActionError(
            'Cảnh báo: hash server ghi vào nhật ký không khớp với form bạn gửi. Hãy hủy nhiệm vụ này và báo Quản trị viên.',
          );
        }
        return createResponse;
      },
    });
    if (result) navigate(`/nhiem-vu/${createdTaskId}`, { replace: true });
  };

  return (
    <div className="flex flex-col gap-xl">
      <section className="flex flex-col gap-xs">
        <p className="font-label text-label-md uppercase tracking-wider text-emerald-dark">
          Quản lý nhiệm vụ
        </p>
        <h1 className="page-title">Giao nhiệm vụ mới</h1>
        <p className="page-subtitle">Form dùng chung toàn hệ thống (mục 5.2).</p>
      </section>
      {loadError && <Notice tone="bad">{loadError}</Notice>}
      <AssignTaskForm
        leader={user}
        allStaff={staffList}
        isStaffLoading={isStaffLoading}
        onSubmit={assignTask}
        onCancel={() => navigate('/nhiem-vu')}
        isBusy={isActionRunning}
      />
    </div>
  );
}
