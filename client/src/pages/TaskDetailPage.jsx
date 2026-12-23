// SC08–SC11 Chi tiết nhiệm vụ: nội dung đã giải mã, hành động theo vai trò, bài nộp (Lãnh đạo), nhật
// ký hành động và kiểm toàn vẹn (M07-R06, R10). Chat mã hóa đầu-cuối nằm bên phải (TaskChat, R09).
//
// Hành động hiện theo vai trò và trạng thái (bảng T1–T7). Đây chỉ để giao diện gọn: server vẫn kiểm
// lại tất cả, ẩn nút không phải lớp bảo vệ.
//
// Bản tập trung: mỗi nút là MỘT lời gọi API (useTaskAction). Server trả về trạng thái mới ngay, không
// còn ký giao dịch hay chờ blockchain.
import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, apiErrorCode, apiErrorMessage } from '../api/client.js';
import { useSession } from '../session.jsx';
import { useWs, useWsMessages } from '../ws/WsProvider.jsx';
import {
  availableActions,
  roleInTask,
  computeReasonHash,
  computeSubmissionHash,
  ZERO_HASH,
} from '@taskledger/shared';
import { useTaskAction, TaskActionError } from '../tasks/useTaskAction.jsx';
import { readTaskHistory, verifyTaskForm, verifyReason, verifySubmission } from '../tasks/integrity.js';
import {
  encryptText,
  decryptText,
  encryptForLeader,
  decryptFromStaff,
  fingerprint,
  keyStore,
  signTaskAction,
} from '../crypto/index.js';
import {
  openTaskKey,
  decryptAttachmentMeta,
  encryptAndUploadFile,
  downloadAndDecryptFile,
  saveBlobAsFile,
} from '../tasks/taskCrypto.js';
import { Stamp, Pill, Flag } from '../components/Badges.jsx';
import { Modal, ModalActions } from '../components/Modal.jsx';
import { Icon } from '../components/Icon.jsx';
import { Notice } from '../components/Notice.jsx';
import { ReasonModal } from '../components/ReasonModal.jsx';
import { SubmitModal } from '../components/SubmitModal.jsx';
import { TaskChat } from '../components/TaskChat.jsx';
import { sendChatText } from '../tasks/chatCrypto.js';
import { DataTable } from '../components/DataTable.jsx';
import { IntegrityTab } from '../components/IntegrityTab.jsx';
import { useToast } from '../components/Toast.jsx';
import {
  ACTION_LABEL,
  ZERO_HASH_TEXT,
  formatDateTime,
  formatDeadline,
  isClosedStatus,
  isOverdue,
  shorten,
  STATUS_LABEL,
} from '../labels.js';

/** Kết quả kiểm toàn vẹn của một mục: đang chạy, khớp, hay không khớp. */
function IntegrityResult({ result }) {
  if (!result) return null;
  if (result === 'running')
    return <span className="font-body text-body-sm text-on-surface-secondary">Đang đọc nhật ký…</span>;
  return (
    <span
      className={`inline-flex items-center gap-xs font-body text-body-sm ${result.ok ? 'text-emerald-dark' : 'text-crimson-dark'}`}
      role="status"
    >
      <Icon name={result.ok ? 'verified' : 'gpp_bad'} className="text-body-md" />
      {result.message}
    </span>
  );
}

/** Giải mã toàn bộ phần đọc được của nhiệm vụ bằng khóa nhiệm vụ. */
async function decryptTaskDetail(task, myUserId) {
  const taskKey = await openTaskKey(task, myUserId);
  const title = await decryptText(taskKey, task.encTitle);
  if (!task.encDescription) return { task, taskKey, title, isSummaryOnly: true };
  const description = await decryptText(taskKey, task.encDescription);
  const feedbacks = await Promise.all(
    (task.feedbacks ?? []).map(async feedback => ({
      ...feedback,
      reason: await decryptText(taskKey, feedback.encReason).catch(() => null),
    })),
  );
  const attachments = await Promise.all(
    (task.attachments ?? []).map(async attachment => ({
      ...attachment,
      meta: await decryptAttachmentMeta(attachment, taskKey).catch(() => null),
    })),
  );
  return { task, taskKey, title, description, feedbacks, attachments, isSummaryOnly: false };
}

function SubmissionsTab({ task, onIntegrityCheck, integrityResults }) {
  const showToast = useToast();
  const [submissions, setSubmissions] = useState(null);
  const [errorMessage, setErrorMessage] = useState('');

  useEffect(() => {
    let isCancelled = false;
    (async () => {
      try {
        const { data } = await api.get(`/tasks/${task.id}/submissions`);
        const myPrivateKey = keyStore.getPrivateKey();
        const decrypted = await Promise.all(
          data.items.map(async submission => ({
            ...submission,
            content: await decryptFromStaff(myPrivateKey, submission.encContent, task.id).catch(() => null),
          })),
        );
        if (!isCancelled) setSubmissions(decrypted.reverse()); // mới nhất lên đầu
      } catch (error) {
        if (!isCancelled) setErrorMessage(apiErrorMessage(error));
      }
    })();
    return () => {
      isCancelled = true;
    };
  }, [task.id]);

  const downloadFile = async fileInfo => {
    try {
      const { name, blob } = await downloadAndDecryptFile(fileInfo);
      saveBlobAsFile(blob, name);
    } catch {
      showToast('Không tải hoặc không giải mã được file.', 'bad');
    }
  };

  if (errorMessage) return <Notice tone="bad">{errorMessage}</Notice>;
  if (!submissions) return <p className="field-hint">Đang tải bài nộp…</p>;
  return (
    <>
      {submissions.length === 0 && <p className="field-hint">Chưa có bài nộp.</p>}
      {submissions.map((submission, index) => (
        <article
          key={submission.id}
          className={`flex flex-col gap-sm rounded-md border p-lg ${
            index === 0 ? 'border-emerald-border bg-emerald-surface/30' : 'border-outline bg-surface'
          }`}
        >
          <div className="flex items-center justify-between gap-sm">
            <span className="font-title text-title-sm text-on-surface">
              Phiên bản v{submission.version}
              {index === 0 ? ' (mới nhất)' : ''}
            </span>
            <span className="font-label text-label-md tabular-nums text-on-surface-secondary">
              {formatDateTime(submission.createdAt)}
            </span>
          </div>
          {submission.content ? (
            <>
              {/* Văn bản thuần: React tự thoát ký tự HTML, không bao giờ chèn HTML (R09). */}
              <p className="whitespace-pre-wrap font-body text-body-md text-on-surface">
                {submission.content.content}
              </p>
              {submission.content.note && <p className="field-hint">Ghi chú: {submission.content.note}</p>}
              {submission.content.files?.length > 0 && (
                <div className="flex flex-wrap items-center gap-sm">
                  {submission.content.files.map(fileInfo => (
                    <button
                      key={fileInfo.attachmentId}
                      type="button"
                      className="btn-secondary btn-sm"
                      onClick={() => downloadFile(fileInfo)}
                    >
                      <Icon name="download" className="text-body-md" />
                      {fileInfo.name}
                    </button>
                  ))}
                </div>
              )}
            </>
          ) : (
            <p className="font-body text-body-sm text-crimson-dark">Không giải mã được bài nộp này.</p>
          )}
          <div className="flex flex-wrap items-center justify-between gap-sm border-t border-outline pt-sm">
            <span className="font-label text-label-md text-on-surface-secondary">
              Hash <span className="font-mono text-mono-sm">{shorten(submission.submissionHash, 10, 8)}</span>
            </span>
            <button
              type="button"
              className="font-label text-label-md text-emerald-dark underline-offset-2 hover:underline"
              onClick={() =>
                onIntegrityCheck(`submission-${submission.id}`, history =>
                  verifySubmission(submission, task.id, history),
                )
              }
            >
              Xác minh toàn vẹn
            </button>
          </div>
          <IntegrityResult result={integrityResults[`submission-${submission.id}`]} />
        </article>
      ))}
      <Notice tone="lock">
        Bài nộp được mã hóa bằng khóa công khai của bạn (ECIES) nên chỉ bạn giải mã được.
      </Notice>
    </>
  );
}

/** Tab nhật ký: mọi hành động trên nhiệm vụ, đọc từ bảng task_events (chỉ ghi thêm, không sửa được). */
function HistoryTab({ history }) {
  if (!history) return <p className="field-hint">Đang tải nhật ký…</p>;
  if (history.error) return <Notice tone="bad">{history.error}</Notice>;
  return (
    <>
      <p className="field-hint">
        Mỗi lần giao, nhận, nộp, làm lại, hoàn thành, hủy, server ghi một dòng kèm hash của dữ liệu. Nút “Xác
        minh toàn vẹn” tự tính lại hash trên trình duyệt rồi so với dòng tương ứng.
      </p>
      <DataTable
        caption="Nhật ký hành động"
        rowKey={historyItem => historyItem.id}
        rows={[...history.items].reverse()}
        columns={[
          {
            key: 'action',
            label: 'Hành động',
            render: historyItem => (
              <span className="font-title text-title-sm">{ACTION_LABEL[historyItem.action]}</span>
            ),
          },
          {
            key: 'actor',
            label: 'Người thực hiện',
            render: historyItem => historyItem.actorName ?? 'Tài khoản đã bị xóa',
          },
          {
            key: 'at',
            label: 'Thời gian',
            className: 'whitespace-nowrap tabular-nums',
            render: historyItem => formatDateTime(historyItem.at),
          },
          {
            key: 'dataHash',
            label: 'dataHash',
            className: 'font-mono text-mono-sm text-on-surface-secondary',
            render: historyItem =>
              historyItem.dataHash === ZERO_HASH_TEXT ? '0x0' : shorten(historyItem.dataHash),
          },
        ]}
      />
    </>
  );
}

/**
 * Vòng đời nhiệm vụ trên đầu trang (bản mẫu sc_08): Đã giao → Đang thực hiện → Đã nộp → Hoàn thành.
 * Bước đã qua có dấu tích, bước hiện tại tô navy. Nhiệm vụ bị hủy thì chỉ hiện nhãn "Đã hủy".
 */
const LIFECYCLE = ['ASSIGNED', 'IN_PROGRESS', 'SUBMITTED', 'COMPLETED'];

function LifecycleSteps({ status }) {
  if (status === 'CANCELLED') return <Pill status={status} />;
  const currentIndex = LIFECYCLE.indexOf(status);
  return (
    <ol
      className="flex flex-wrap items-center gap-sm font-label text-label-md"
      aria-label="Vòng đời nhiệm vụ"
    >
      {LIFECYCLE.map((stepStatus, index) => {
        const isDone = index < currentIndex || status === 'COMPLETED';
        const isCurrent = index === currentIndex && status !== 'COMPLETED';
        return (
          <li
            key={stepStatus}
            className="flex items-center gap-sm"
            aria-current={isCurrent ? 'step' : undefined}
          >
            {index > 0 && <span className="h-px w-6 bg-outline-strong" aria-hidden="true" />}
            <span
              className={`inline-flex items-center gap-xs ${
                isCurrent ? 'text-primary' : isDone ? 'text-emerald-dark' : 'text-on-surface-muted'
              }`}
            >
              <Icon
                name={isDone ? 'check_circle' : isCurrent ? 'radio_button_checked' : 'radio_button_unchecked'}
                filled={isDone}
                className="text-body-md"
              />
              {STATUS_LABEL[stepStatus]}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

export function TaskDetailPage() {
  const { taskId } = useParams();
  const { user } = useSession();
  const showToast = useToast();
  const { runTaskAction, isActionRunning } = useTaskAction();
  const { wsClient } = useWs();
  const [detail, setDetail] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [history, setHistory] = useState(null);
  const [activeTab, setActiveTab] = useState('content');
  const [openModal, setOpenModal] = useState(null);
  const [integrityResults, setIntegrityResults] = useState({});
  const [leaderKeyFingerprint, setLeaderKeyFingerprint] = useState('');

  const loadTask = useCallback(async () => {
    try {
      const { data } = await api.get(`/tasks/${taskId}`);
      setDetail(await decryptTaskDetail(data, user.id));
      setLoadError('');
      readTaskHistory(taskId)
        .then(items => setHistory({ items }))
        .catch(error => setHistory({ items: [], error: apiErrorMessage(error) }));
    } catch (error) {
      setLoadError(
        apiErrorCode(error) === 'NOT_FOUND'
          ? 'Không tìm thấy nhiệm vụ, hoặc bạn không có quyền xem.'
          : error.response
            ? apiErrorMessage(error)
            : 'Không giải mã được nhiệm vụ này bằng khóa của bạn.',
      );
    }
  }, [taskId, user.id]);

  useEffect(() => {
    loadTask();
  }, [loadTask]);

  // Người khác vừa làm gì đó trên nhiệm vụ (WebSocket báo task.updated): tải lại cho đúng trạng thái.
  useWsMessages(message => {
    if ((message.type === 'task.updated' || message.type === 'notify') && message.taskId === taskId)
      loadTask();
  });

  const task = detail?.task;
  useEffect(() => {
    if (task?.leaderPublicKey) fingerprint(task.leaderPublicKey).then(setLeaderKeyFingerprint);
  }, [task?.leaderPublicKey]);

  if (loadError) {
    return (
      <div className="flex flex-col gap-lg">
        <Link to="/nhiem-vu" className="btn-secondary btn-sm w-fit">
          <Icon name="arrow_back" className="text-body-md" />
          Danh sách
        </Link>
        <Notice tone="bad">{loadError}</Notice>
      </div>
    );
  }
  if (!detail) return <p className="field-hint">Đang tải và giải mã…</p>;

  const isClosed = isClosedStatus(task.status);
  const backLink = (
    <Link
      to={isClosed && user.role === 'LEADER' ? '/kho-luu-tru' : '/nhiem-vu'}
      className="inline-flex items-center gap-xs font-label text-label-md text-on-surface-secondary hover:text-on-surface"
    >
      <Icon name="arrow_back" className="text-body-md" />
      {isClosed && user.role === 'LEADER' ? 'Kho lưu trữ' : 'Danh sách'}
    </Link>
  );

  // BR-07: Nhân viên chỉ còn thấy bản tóm tắt khi nhiệm vụ đã kết thúc.
  if (detail.isSummaryOnly) {
    return (
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-lg">
        {backLink}
        <section className="panel-card flex flex-col gap-md p-xl">
          <h1 className="page-title">{detail.title}</h1>
          <div className="flex flex-wrap items-center gap-sm font-body text-body-sm text-on-surface-secondary">
            <Pill status={task.status} /> kết thúc {formatDateTime(task.closedAt)}
          </div>
          <Notice tone="info">Nội dung đã chuyển vào kho của Lãnh đạo.</Notice>
        </section>
      </div>
    );
  }

  // Vai của mình trong nhiệm vụ, tính bằng CÙNG hàm mà server dùng (shared/taskStateMachine.js).
  const myRole = roleInTask({
    userId: user.id,
    leaderId: task.leaderId,
    submitterId: task.submitterId,
    memberIds: task.memberIds,
  });
  const { isLeader, isSubmitter } = myRole;
  const leaderName =
    history?.items?.find(historyItem => historyItem.action === 'create')?.actorName ?? 'Lãnh đạo';

  /** Chạy một hành động; thành công thì tải lại nhiệm vụ để thấy trạng thái mới. */
  const runAndReload = async options => {
    const result = await runTaskAction(options);
    if (result) loadTask();
    return result;
  };

  /**
   * Ký một hành động bằng khóa ký của mình (A GĐ6). dataHash phải tính ĐÚNG như server sẽ tính từ bản mã
   * gửi đi: server dựng lại câu được ký từ hash nó tự tính, lệch một bit là 400 và không ghi gì.
   */
  const signAction = (action, dataHash) =>
    signTaskAction(keyStore.getSigningKey(), { taskId: task.id, action, actorId: user.id, dataHash });

  const runAccept = () =>
    runAndReload({
      successMessage: 'Đã nhận nhiệm vụ.',
      // Nhận việc không kèm dữ liệu: ký 32 byte 0.
      perform: async () =>
        api.post(`/tasks/${task.id}/accept`, { signature: await signAction('accept', ZERO_HASH) }),
    });

  const runFeedback = async reason => {
    setOpenModal(null);
    await runAndReload({
      successMessage: 'Đã gửi phản hồi cho Lãnh đạo.',
      perform: async () => {
        // Mã hóa bằng khóa nhiệm vụ NGAY TRÊN TRÌNH DUYỆT: server chỉ nhận bản mã.
        const encReason = await encryptText(detail.taskKey, reason);
        const signature = await signAction('feedback', await computeReasonHash(encReason));
        return api.post(`/tasks/${task.id}/feedback`, { encReason, signature });
      },
    });
  };

  const runRework = async reason => {
    setOpenModal(null);
    const result = await runAndReload({
      successMessage: 'Đã yêu cầu làm lại.',
      perform: async () => {
        const encReason = await encryptText(detail.taskKey, reason);
        const signature = await signAction('rework', await computeReasonHash(encReason));
        return api.post(`/tasks/${task.id}/rework`, { encReason, signature });
      },
    });
    // Server chỉ lưu hash của lý do (để đối chiếu trong nhật ký). Để Người nộp đọc được lý do, đăng nó
    // vào chat dưới dạng tin mã hóa đầu-cuối như mọi tin khác.
    if (result && wsClient) {
      await sendChatText(wsClient, detail.taskKey, task.id, user.id, `Yêu cầu làm lại: ${reason}`).catch(
        () => {},
      );
    }
  };

  const runSubmit = async ({ content, note, files }) => {
    setOpenModal(null);
    await runAndReload({
      successMessage: 'Đã nộp kết quả.',
      perform: async () => {
        if (!task.leaderPublicKey) throw new TaskActionError('Không có khóa công khai của Lãnh đạo.');
        const uploadedFiles = [];
        for (const file of files)
          uploadedFiles.push(await encryptAndUploadFile(file, detail.taskKey, 'SUBMISSION'));
        // Khóa file nằm TRONG bản mã gửi riêng Lãnh đạo: đồng nghiệp có khóa nhiệm vụ cũng không mở được.
        const encContent = await encryptForLeader(
          task.leaderPublicKey,
          {
            content,
            note,
            files: uploadedFiles.map(uploaded => ({
              attachmentId: uploaded.id,
              name: uploaded.name,
              mimeType: uploaded.mimeType,
              fileKey: uploaded.fileKey,
            })),
          },
          task.id,
        );
        // Số phiên bản server sắp gán = số lần làm lại + 1: lần nộp đầu là v1, mỗi lần "làm lại" mở đúng
        // một lần nộp mới. Con số này nằm trong submissionHash nên phải tính đúng thì chữ ký mới khớp.
        const submissionHash = await computeSubmissionHash({
          taskId: task.id,
          version: task.reworkCount + 1,
          encContent,
          attachmentHashes: uploadedFiles.map(uploaded => uploaded.sha256),
        });
        return api.post(`/tasks/${task.id}/submissions`, {
          encContent,
          attachmentIds: uploadedFiles.map(uploaded => uploaded.id),
          signature: await signAction('submit', submissionHash),
        });
      },
    });
  };

  /**
   * Hoàn thành hoặc hủy (mục 9.5): một lời gọi. Server tự khóa phòng chat, tính dấu vân tay chatDigest,
   * xóa chat và đóng nhiệm vụ trong cùng một transaction.
   */
  const runClose = async closeAction => {
    setOpenModal(null);
    await runAndReload({
      successMessage: closeAction === 'complete' ? 'Đã ghi nhận hoàn thành.' : 'Đã hủy nhiệm vụ.',
      // Người dùng ký "đồng ý đóng" (32 byte 0): chatDigest chỉ có SAU khi server khóa phòng chat.
      perform: async () =>
        api.post(`/tasks/${task.id}/${closeAction}`, { signature: await signAction(closeAction, ZERO_HASH) }),
    });
  };

  /** Chạy một phép kiểm toàn vẹn: đọc nhật ký MỚI NHẤT rồi giao cho hàm kiểm cụ thể. */
  const runIntegrityCheck = async (resultKey, checkWithHistory) => {
    setIntegrityResults(current => ({ ...current, [resultKey]: 'running' }));
    try {
      const historyItems = await readTaskHistory(task.id);
      const result = await checkWithHistory(historyItems);
      setIntegrityResults(current => ({ ...current, [resultKey]: result }));
    } catch (error) {
      setIntegrityResults(current => ({ ...current, [resultKey]: { ok: false, message: error.message } }));
    }
  };

  const downloadFormFile = async attachment => {
    try {
      const { name, blob } = await downloadAndDecryptFile({
        attachmentId: attachment.id,
        ...attachment.meta,
      });
      saveBlobAsFile(blob, name);
    } catch {
      showToast('Không tải hoặc không giải mã được file.', 'bad');
    }
  };

  // Nút nào hiện là do máy trạng thái CHUNG quyết định (availableActions), không viết if riêng ở đây.
  // Nhờ vậy giao diện không bao giờ hiện nút mà server chắc chắn từ chối. Ẩn nút chỉ để gọn: server
  // vẫn kiểm lại mọi lời gọi.
  const actionButtonConfig = {
    accept: { label: 'Nhận nhiệm vụ', className: 'btn-primary', onClick: runAccept },
    submit: { label: 'Nộp kết quả', className: 'btn-primary', onClick: () => setOpenModal('submit') },
    feedback: {
      label: 'Báo không thực hiện được',
      className: 'btn-secondary',
      onClick: () => setOpenModal('feedback'),
    },
    rework: { label: 'Yêu cầu làm lại', className: 'btn-secondary', onClick: () => setOpenModal('rework') },
    complete: {
      label: 'Ghi nhận hoàn thành',
      className: 'btn-success',
      onClick: () => setOpenModal('complete'),
    },
    cancel: {
      label: 'Hủy nhiệm vụ',
      // Viền đỏ nhạt, không tô đỏ cả nút: hủy là việc hiếm, không nên nổi bật bằng nút chính.
      className: 'btn-secondary border-crimson-border text-crimson-dark hover:bg-crimson-surface',
      onClick: () => setOpenModal('cancel'),
    },
  };
  // Thứ tự HIỂN THỊ: nút chính đứng đầu (Nộp trước Báo không làm được), Hủy luôn ở cuối.
  const BUTTON_DISPLAY_ORDER = ['accept', 'submit', 'feedback', 'rework', 'complete', 'cancel'];
  // Tài khoản tạo khóa trước GĐ6 không có khóa ký: không ký được thì không hiện nút nào (bấm cũng 409).
  const hasSigningKey = Boolean(keyStore.getSigningKey());
  const allowedActions = hasSigningKey ? availableActions(task.status, myRole) : [];
  const actionButtons = BUTTON_DISPLAY_ORDER.filter(action => allowedActions.includes(action)).map(action => {
    const config = actionButtonConfig[action];
    return (
      <button
        key={action}
        className={`${config.className} btn-sm`}
        disabled={isActionRunning}
        onClick={config.onClick}
      >
        {config.label}
      </button>
    );
  });
  // Đang chờ duyệt thì thêm lối tắt sang tab bài nộp (không phải hành động đổi trạng thái).
  if (allowedActions.includes('complete')) {
    actionButtons.unshift(
      <button key="view" className="btn-secondary btn-sm" onClick={() => setActiveTab('submissions')}>
        Xem bài nộp
      </button>,
    );
  }

  const tabs = [
    ['content', 'Nội dung'],
    ...(isLeader ? [['submissions', 'Bài nộp']] : []),
    ['history', `Nhật ký${history?.items ? ` (${history.items.length})` : ''}`],
    ['integrity', 'Kiểm tra toàn vẹn'], // A GĐ7
  ];

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-lg">
      <section className="panel-card flex flex-col gap-lg p-xl">
        <div className="flex flex-wrap items-center gap-sm">
          {backLink}
          <span className="text-on-surface-muted" aria-hidden="true">
            /
          </span>
          <Stamp level={task.classification} />
          <Pill status={task.status} />
          {isOverdue(task) && <Flag icon="warning">Quá hạn</Flag>}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-md">
          <h1 className="page-title">{detail.title}</h1>
          <div className="flex flex-wrap items-center gap-sm">{actionButtons}</div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-md border-t border-outline pt-md">
          <LifecycleSteps status={task.status} />
          <div className="flex flex-wrap items-center gap-md font-label text-label-md tabular-nums text-on-surface-secondary">
            <span className="inline-flex items-center gap-xs">
              <Icon name="person" className="text-body-md" />
              Giao bởi {leaderName}
            </span>
            <span className="inline-flex items-center gap-xs">
              <Icon name="event" className="text-body-md" />
              {formatDateTime(task.createdAt)}
            </span>
            <span className="inline-flex items-center gap-xs">
              <Icon name="schedule" className="text-body-md" />
              Hạn chót {formatDeadline(task.deadline)}
            </span>
            {task.reworkCount > 0 && <span>Đã yêu cầu làm lại {task.reworkCount} lần</span>}
          </div>
        </div>
      </section>

      {!hasSigningKey && !isClosed && (
        <Notice tone="warn">
          Tài khoản của bạn tạo khóa trước khi có chữ ký hành động nên chưa thao tác được (vẫn đọc và chat
          được). Hãy báo Quản trị viên cấp lại khóa; nhiệm vụ đã nhận trước đó sẽ không đọc được nữa.
        </Notice>
      )}
      {isSubmitter && task.status === 'SUBMITTED' && (
        <Notice tone="lock">
          Bạn đã nộp bài. Nội dung được mã hóa bằng khóa công khai của Lãnh đạo nên chỉ Lãnh đạo đọc được, kể
          cả bạn cũng không xem lại được.
        </Notice>
      )}

      <div className="grid grid-cols-1 items-start gap-lg lg:grid-cols-12">
        <section className="panel-card flex flex-col overflow-hidden lg:col-span-7">
          <div
            className="flex flex-wrap items-center gap-xs border-b border-outline px-lg py-md"
            role="tablist"
            aria-label="Nội dung nhiệm vụ"
          >
            {tabs.map(([tabKey, tabLabel]) => (
              <button
                key={tabKey}
                role="tab"
                aria-selected={activeTab === tabKey}
                onClick={() => setActiveTab(tabKey)}
                className={`rounded-full px-md py-xs font-label text-label-md transition-colors ${
                  activeTab === tabKey
                    ? 'bg-primary text-on-primary'
                    : 'bg-surface-subtle text-on-surface-secondary hover:text-on-surface'
                }`}
              >
                {tabLabel}
              </button>
            ))}
          </div>

          {activeTab === 'content' && (
            <div role="tabpanel" className="flex flex-col gap-lg p-xl">
              <div className="flex flex-wrap items-center justify-between gap-sm rounded-sm border border-emerald-border bg-emerald-surface px-md py-sm">
                <span className="inline-flex items-center gap-sm font-body text-body-sm text-emerald-dark">
                  <Icon name="lock_open" className="text-headline-md" />
                  Đã giải mã trên trình duyệt bằng khóa nhiệm vụ. Server chỉ lưu bản mã.
                </span>
              </div>
              <p className="whitespace-pre-wrap font-body text-body-md text-on-surface">
                {detail.description}
              </p>

              {detail.attachments.length > 0 && (
                <div className="flex flex-col gap-sm">
                  <h3 className="font-title text-title-sm text-on-surface">File đính kèm</h3>
                  <div className="grid grid-cols-1 gap-sm sm:grid-cols-2">
                    {detail.attachments.map(attachment => (
                      <button
                        key={attachment.id}
                        type="button"
                        className="flex items-center justify-between gap-sm rounded-sm border border-outline bg-surface-canvas p-md text-left transition-colors hover:border-primary disabled:cursor-not-allowed disabled:opacity-60"
                        disabled={!attachment.meta}
                        onClick={() => downloadFormFile(attachment)}
                      >
                        <span className="flex min-w-0 items-center gap-sm">
                          <Icon name="description" className="text-headline-md text-primary" />
                          <span className="truncate font-body text-body-sm text-on-surface">
                            {attachment.meta?.name ?? 'File không giải mã được'}
                          </span>
                        </span>
                        <Icon name="download" className="shrink-0 text-headline-md text-primary" />
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-sm border-t border-outline pt-md">
                <span className="font-label text-label-md text-on-surface-secondary">
                  formHash <span className="font-mono text-mono-sm">{shorten(task.formHash, 10, 8)}</span>
                </span>
                <button
                  type="button"
                  className="font-label text-label-md text-emerald-dark underline-offset-2 hover:underline"
                  onClick={() =>
                    runIntegrityCheck('form', historyItems => verifyTaskForm(task, historyItems))
                  }
                >
                  Xác minh toàn vẹn
                </button>
              </div>
              <IntegrityResult result={integrityResults.form} />

              {detail.feedbacks.length > 0 && (
                <div className="flex flex-col gap-sm">
                  <h3 className="font-title text-title-sm text-on-surface">
                    Phản hồi “không thực hiện được”
                  </h3>
                  {detail.feedbacks.map(feedback => (
                    <article
                      key={feedback.id}
                      className="flex flex-col gap-xs rounded-md border border-amber-border bg-amber-surface p-md"
                    >
                      <span className="font-label text-label-md tabular-nums text-amber-dark">
                        {formatDateTime(feedback.createdAt)}
                      </span>
                      <p className="whitespace-pre-wrap font-body text-body-sm text-on-surface">
                        {feedback.reason ?? <span className="text-crimson-dark">Không giải mã được.</span>}
                      </p>
                      <div className="flex flex-wrap items-center gap-sm">
                        <button
                          type="button"
                          className="font-label text-label-md text-emerald-dark underline-offset-2 hover:underline"
                          onClick={() =>
                            runIntegrityCheck(`feedback-${feedback.id}`, historyItems =>
                              verifyReason(feedback.encReason, historyItems),
                            )
                          }
                        >
                          Xác minh toàn vẹn
                        </button>
                        <IntegrityResult result={integrityResults[`feedback-${feedback.id}`]} />
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </div>
          )}

          {activeTab === 'submissions' && isLeader && (
            <div role="tabpanel" className="flex flex-col gap-lg p-xl">
              <SubmissionsTab
                task={task}
                onIntegrityCheck={runIntegrityCheck}
                integrityResults={integrityResults}
              />
            </div>
          )}

          {activeTab === 'history' && (
            <div role="tabpanel" className="flex flex-col gap-md p-xl">
              <HistoryTab history={history} />
            </div>
          )}

          {activeTab === 'integrity' && (
            <div role="tabpanel" className="flex flex-col gap-lg p-xl">
              <IntegrityTab taskId={task.id} myUserId={user.id} />
            </div>
          )}
        </section>

        <div className="lg:sticky lg:top-20 lg:col-span-5">
          <TaskChat
            task={task}
            taskKey={detail.taskKey}
            myUserId={user.id}
            isClosed={isClosed}
            chatDigest={
              history?.items?.find(
                historyItem => historyItem.action === 'complete' || historyItem.action === 'cancel',
              )?.dataHash
            }
          />
        </div>
      </div>

      {openModal === 'feedback' && (
        <ReasonModal
          title="Báo không thực hiện được"
          intro="Lãnh đạo sẽ thấy cờ “Có phản hồi” và quyết định hủy hoặc cho làm tiếp."
          label="Lý do"
          confirmText="Gửi"
          onClose={() => setOpenModal(null)}
          onConfirm={runFeedback}
        />
      )}
      {openModal === 'rework' && (
        <ReasonModal
          title="Yêu cầu làm lại"
          intro="Nhiệm vụ trở về trạng thái Đang thực hiện."
          label="Cần sửa gì"
          confirmText="Gửi"
          onClose={() => setOpenModal(null)}
          onConfirm={runRework}
        />
      )}
      {openModal === 'submit' && (
        <SubmitModal
          leaderName={leaderName}
          leaderKeyFingerprint={leaderKeyFingerprint}
          onClose={() => setOpenModal(null)}
          onConfirm={runSubmit}
        />
      )}
      {(openModal === 'complete' || openModal === 'cancel') && (
        <Modal
          title={openModal === 'complete' ? 'Ghi nhận hoàn thành' : 'Hủy nhiệm vụ'}
          onClose={() => setOpenModal(null)}
          icon={openModal === 'complete' ? 'task_alt' : 'cancel'}
          iconTone={openModal === 'complete' ? 'emerald' : 'crimson'}
        >
          <p className="font-body text-body-md text-on-surface">
            {openModal === 'complete'
              ? `Ghi nhận bài nộp mới nhất là kết quả cuối cùng của “${detail.title}”.`
              : `Hủy nhiệm vụ “${detail.title}”. Form giao và các bài nộp được giữ lại trong kho của bạn.`}
          </p>
          <Notice tone="bad" icon="delete_forever">
            Toàn bộ chat sẽ bị xóa vĩnh viễn khỏi database. Chỉ còn dấu vân tay chatDigest trong nhật ký.
            Không mở lại được.
          </Notice>
          <ModalActions>
            <button type="button" className="btn-secondary btn-sm" onClick={() => setOpenModal(null)}>
              Quay lại
            </button>
            <button
              type="button"
              className={`${openModal === 'complete' ? 'btn-success' : 'btn-danger'} btn-sm`}
              disabled={isActionRunning}
              onClick={() => runClose(openModal)}
            >
              {openModal === 'complete' ? 'Ghi nhận hoàn thành' : 'Hủy nhiệm vụ'}
            </button>
          </ModalActions>
        </Modal>
      )}
    </div>
  );
}
