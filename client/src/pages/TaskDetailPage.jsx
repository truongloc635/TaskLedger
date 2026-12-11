// SC08–SC11 Chi tiết nhiệm vụ: nội dung đã giải mã, hành động theo vai trò, bài nộp (Lãnh đạo), lịch sử
// blockchain và kiểm toàn vẹn (M07-R06, R10). Chat mã hóa đầu-cuối nằm bên phải (TaskChat, R09).
//
// Hành động hiện theo vai trò và trạng thái (bảng T1–T7). Đây chỉ để giao diện gọn: contract và server
// vẫn kiểm lại tất cả, ẩn nút không phải lớp bảo vệ.
import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, apiErrorCode, apiErrorMessage } from '../api/client.js';
import { useSession } from '../session.jsx';
import { useWs, useWsMessages } from '../ws/WsProvider.jsx';
import { useChainAction } from '../chain/useChainAction.jsx';
import { ChainError } from '../chain/wallet.js';
import {
  readTaskEventsFromNode,
  verifyTaskForm,
  verifyReason,
  verifySubmission,
} from '../chain/integrity.js';
import {
  encryptText,
  decryptText,
  encryptForLeader,
  decryptFromStaff,
  fingerprint,
  keyStore,
} from '../crypto/index.js';
import {
  openTaskKey,
  decryptAttachmentMeta,
  encryptAndUploadFile,
  downloadAndDecryptFile,
  saveBlobAsFile,
} from '../tasks/taskCrypto.js';
import { Stamp, Pill } from '../components/Badges.jsx';
import { Modal } from '../components/Modal.jsx';
import { ReasonModal } from '../components/ReasonModal.jsx';
import { SubmitModal } from '../components/SubmitModal.jsx';
import { TaskChat } from '../components/TaskChat.jsx';
import { sendChatText } from '../tasks/chatCrypto.js';
import { DataTable } from '../components/DataTable.jsx';
import { useToast } from '../components/Toast.jsx';
import {
  ACTION_LABEL,
  CONTRACT_FUNCTION,
  ZERO_HASH_TEXT,
  formatDateTime,
  formatDeadline,
  isClosedStatus,
  isOverdue,
  shorten,
} from '../labels.js';

/** Kết quả kiểm toàn vẹn của một mục: đang chạy, khớp, hay không khớp. */
function IntegrityResult({ result }) {
  if (!result) return null;
  if (result === 'running') return <span className="small muted">Đang đọc blockchain…</span>;
  return (
    <span className={result.ok ? 'ok-t small' : 'bad-t small'} role="status">
      {result.message}
    </span>
  );
}

/** Đọc sự kiện thẳng từ node; lỗi (node tắt, sai cổng) thì trả câu báo dễ hiểu. */
async function readNodeEventsOrThrow(chainTaskId) {
  try {
    return await readTaskEventsFromNode(chainTaskId);
  } catch {
    throw new Error('Không đọc được node Hardhat ở 127.0.0.1:8545. Kiểm tra node đang chạy.');
  }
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

  if (errorMessage) return <div className="note bad">{errorMessage}</div>;
  if (!submissions) return <p className="muted">Đang tải bài nộp…</p>;
  return (
    <>
      {submissions.length === 0 && <p className="muted">Chưa có bài nộp.</p>}
      {submissions.map((submission, index) => (
        <div className="ver" key={submission.id}>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <b>
              Phiên bản v{submission.version}
              {index === 0 ? ' (mới nhất)' : ''}
            </b>
            <span className="small muted">{formatDateTime(submission.createdAt)}</span>
          </div>
          {submission.content ? (
            <>
              {/* Văn bản thuần: React tự thoát ký tự HTML, không bao giờ chèn HTML (R09). */}
              <p style={{ marginTop: 8, whiteSpace: 'pre-wrap' }}>{submission.content.content}</p>
              {submission.content.note && <p className="small muted">Ghi chú: {submission.content.note}</p>}
              {submission.content.files?.length > 0 && (
                <div className="row small">
                  File:
                  {submission.content.files.map(fileInfo => (
                    <button
                      key={fileInfo.attachmentId}
                      type="button"
                      className="btn ghost sm"
                      onClick={() => downloadFile(fileInfo)}
                    >
                      {fileInfo.name}
                    </button>
                  ))}
                </div>
              )}
            </>
          ) : (
            <p className="bad-t">Không giải mã được bài nộp này.</p>
          )}
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <span className="small">
              Hash <span className="mono muted">{shorten(submission.submissionHash, 10, 8)}</span>
            </span>
            <button
              type="button"
              className="btn ghost sm"
              onClick={() =>
                onIntegrityCheck(`submission-${submission.id}`, events =>
                  verifySubmission(submission, task.chainTaskId, events),
                )
              }
            >
              Xác minh toàn vẹn
            </button>
          </div>
          <IntegrityResult result={integrityResults[`submission-${submission.id}`]} />
        </div>
      ))}
      <div className="note lock">
        Bài nộp được mã hóa bằng khóa công khai của bạn (ECIES) nên chỉ bạn giải mã được.
      </div>
    </>
  );
}

function ChainHistoryTab({ task, chainHistory }) {
  if (task.chainTaskId === null) return <p className="muted">Nhiệm vụ chưa được blockchain xác nhận.</p>;
  if (!chainHistory) return <p className="muted">Đang tải lịch sử…</p>;
  if (chainHistory.error) return <div className="note bad">{chainHistory.error}</div>;
  return (
    <>
      <p className="small muted">
        Sự kiện TaskEvent của nhiệm vụ #{task.chainTaskId}. Nút “Xác minh toàn vẹn” đọc thẳng node Hardhat từ
        trình duyệt, không qua server.
      </p>
      <DataTable
        caption="Lịch sử blockchain"
        rowKey={chainEvent => chainEvent.txHash}
        rows={[...chainHistory.items].reverse()}
        columns={[
          {
            key: 'action',
            label: 'Hành động',
            render: chainEvent => (
              <>
                <b>{ACTION_LABEL[chainEvent.action]}</b>
                <div className="small muted mono">{CONTRACT_FUNCTION[chainEvent.action]}()</div>
              </>
            ),
          },
          {
            key: 'actor',
            label: 'Người thực hiện',
            render: chainEvent => (
              <>
                {chainEvent.actorName ?? 'Ví không còn gắn tài khoản'}
                <div className="small muted mono">{shorten(chainEvent.actorWallet)}</div>
              </>
            ),
          },
          { key: 'at', label: 'Thời gian', render: chainEvent => formatDateTime(chainEvent.at) },
          { key: 'block', label: 'Block', className: 'mono' },
          {
            key: 'tx',
            label: 'Giao dịch',
            className: 'mono',
            render: chainEvent => shorten(chainEvent.txHash),
          },
          {
            key: 'dataHash',
            label: 'dataHash',
            className: 'mono',
            render: chainEvent =>
              chainEvent.dataHash === ZERO_HASH_TEXT ? '0x0' : shorten(chainEvent.dataHash),
          },
        ]}
      />
    </>
  );
}

export function TaskDetailPage() {
  const { taskId } = useParams();
  const { user } = useSession();
  const showToast = useToast();
  const { startChainAction, chainActionModal } = useChainAction();
  const { wsClient } = useWs();
  const [detail, setDetail] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [chainHistory, setChainHistory] = useState(null);
  const [activeTab, setActiveTab] = useState('content');
  const [openModal, setOpenModal] = useState(null);
  const [integrityResults, setIntegrityResults] = useState({});
  const [leaderKeyFingerprint, setLeaderKeyFingerprint] = useState('');

  const loadTask = useCallback(async () => {
    try {
      const { data } = await api.get(`/tasks/${taskId}`);
      setDetail(await decryptTaskDetail(data, user.id));
      setLoadError('');
      if (data.chainTaskId !== null && data.chainTaskId !== undefined) {
        api
          .get(`/tasks/${taskId}/chain-history`)
          .then(response => setChainHistory(response.data))
          .catch(error => setChainHistory({ items: [], error: apiErrorMessage(error) }));
      }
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

  // Bước 5 của luồng ghi chain: trạng thái mới đến qua WebSocket (task.updated) thì tải lại.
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
      <>
        <Link to="/nhiem-vu" className="btn ghost sm">
          ← Danh sách
        </Link>
        <div className="note bad" role="alert" style={{ marginTop: 14 }}>
          {loadError}
        </div>
      </>
    );
  }
  if (!detail) return <p className="muted">Đang tải và giải mã…</p>;

  const isClosed = isClosedStatus(task.status);
  const backLink = (
    <Link to={isClosed && user.role === 'LEADER' ? '/kho-luu-tru' : '/nhiem-vu'} className="btn ghost sm">
      ← {isClosed && user.role === 'LEADER' ? 'Kho lưu trữ' : 'Danh sách'}
    </Link>
  );

  // BR-07: Nhân viên chỉ còn thấy bản tóm tắt khi nhiệm vụ đã kết thúc.
  if (detail.isSummaryOnly) {
    return (
      <>
        {backLink}
        <div className="card" style={{ marginTop: 14 }}>
          <h1 style={{ fontSize: 24 }}>{detail.title}</h1>
          <p style={{ marginTop: 8 }}>
            <Pill status={task.status} /> · kết thúc {formatDateTime(task.closedAt)}
          </p>
          <p className="muted">Nội dung đã chuyển vào kho của Lãnh đạo.</p>
        </div>
      </>
    );
  }

  const isLeader = task.leaderId === user.id;
  const isSubmitter = task.submitterId === user.id;
  const isMember = task.memberIds.includes(user.id);
  const hasNoWallet = !user.wallet;
  const leaderName =
    chainHistory?.items?.find(chainEvent => chainEvent.action === 'Create')?.actorName ?? 'Lãnh đạo';

  const afterChainAction = result => {
    if (result) loadTask();
  };

  /** Hành động có bước chuẩn bị ở server trả contractCall: feedback, rework, submit. */
  const fromContractCall = contractCall => ({
    taskId: task.id,
    method: contractCall.method,
    args: contractCall.args,
  });

  const runAccept = async () =>
    afterChainAction(
      await startChainAction({
        title: 'Nhận nhiệm vụ',
        action: 'Accept',
        successMessage: 'Đã nhận nhiệm vụ.',
        prepare: async () => ({ taskId: task.id, method: 'accept', args: [task.chainTaskId] }),
      }),
    );

  const runFeedback = async reason => {
    setOpenModal(null);
    afterChainAction(
      await startChainAction({
        title: 'Báo không thực hiện được',
        action: 'Feedback',
        successMessage: 'Đã gửi phản hồi cho Lãnh đạo.',
        prepare: async () => {
          const encReason = await encryptText(detail.taskKey, reason);
          const { data } = await api.post(`/tasks/${task.id}/feedback`, { encReason });
          return fromContractCall(data.contractCall);
        },
      }),
    );
  };

  const runRework = async reason => {
    setOpenModal(null);
    const result = await startChainAction({
      title: 'Yêu cầu làm lại',
      action: 'Rework',
      successMessage: 'Đã yêu cầu làm lại.',
      prepare: async () => {
        const encReason = await encryptText(detail.taskKey, reason);
        const { data } = await api.post(`/tasks/${task.id}/rework`, { encReason });
        return fromContractCall(data.contractCall);
      },
    });
    // Server chỉ lưu hash của lý do (để đối chiếu với chain). Để Người nộp đọc được lý do, đăng nó vào
    // chat dưới dạng tin mã hóa đầu-cuối như mọi tin khác.
    if (result && wsClient) {
      await sendChatText(wsClient, detail.taskKey, task.id, user.id, `Yêu cầu làm lại: ${reason}`).catch(
        () => {},
      );
    }
    afterChainAction(result);
  };

  const runSubmit = async ({ content, note, files }) => {
    setOpenModal(null);
    afterChainAction(
      await startChainAction({
        title: 'Nộp kết quả',
        action: 'Submit',
        successMessage: 'Đã nộp kết quả.',
        prepare: async () => {
          if (!task.leaderPublicKey)
            throw new ChainError('NO_LEADER_KEY', 'Không có khóa công khai của Lãnh đạo.');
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
          const { data } = await api.post(`/tasks/${task.id}/submissions`, {
            encContent,
            attachmentIds: uploadedFiles.map(uploaded => uploaded.id),
          });
          return fromContractCall(data.contractCall);
        },
      }),
    );
  };

  /** Hoàn thành hoặc hủy: server khóa phòng chat, tính chatDigest rồi mới ký (mục 9.5). */
  const runClose = async closeAction => {
    setOpenModal(null);
    afterChainAction(
      await startChainAction({
        title: closeAction === 'Complete' ? 'Ghi nhận hoàn thành' : 'Hủy nhiệm vụ',
        action: closeAction,
        successMessage: closeAction === 'Complete' ? 'Đã ghi nhận hoàn thành.' : 'Đã hủy nhiệm vụ.',
        prepare: async () => {
          const { data } = await api.get(`/tasks/${task.id}/chat-digest`);
          const contractCall =
            closeAction === 'Complete' ? data.contractCalls.complete : data.contractCalls.cancel;
          if (!contractCall)
            throw new ChainError('NOT_ALLOWED', 'Chưa thể ghi nhận hoàn thành ở trạng thái này.');
          return fromContractCall(contractCall);
        },
      }),
    );
  };

  /** Chạy một phép kiểm toàn vẹn: đọc sự kiện từ node rồi giao cho hàm kiểm cụ thể. */
  const runIntegrityCheck = async (resultKey, checkWithEvents) => {
    setIntegrityResults(current => ({ ...current, [resultKey]: 'running' }));
    try {
      const events = await readNodeEventsOrThrow(task.chainTaskId);
      const result = await checkWithEvents(events);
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

  const actionButtons = [];
  if (!isClosed && task.status !== 'PENDING_CHAIN') {
    if (isSubmitter && task.status === 'ASSIGNED')
      actionButtons.push(
        <button key="accept" className="btn" disabled={hasNoWallet} onClick={runAccept}>
          Nhận nhiệm vụ
        </button>,
      );
    if (isSubmitter && task.status === 'IN_PROGRESS')
      actionButtons.push(
        <button
          key="submit"
          className="btn danger"
          disabled={hasNoWallet}
          onClick={() => setOpenModal('submit')}
        >
          Nộp kết quả
        </button>,
      );
    if (isMember && (task.status === 'ASSIGNED' || task.status === 'IN_PROGRESS'))
      actionButtons.push(
        <button
          key="feedback"
          className="btn ghost"
          disabled={hasNoWallet}
          onClick={() => setOpenModal('feedback')}
        >
          Báo không thực hiện được
        </button>,
      );
    if (isLeader && task.status === 'SUBMITTED') {
      actionButtons.push(
        <button key="view" className="btn ghost" onClick={() => setActiveTab('submissions')}>
          Xem bài nộp
        </button>,
        <button
          key="rework"
          className="btn ghost"
          disabled={hasNoWallet}
          onClick={() => setOpenModal('rework')}
        >
          Yêu cầu làm lại
        </button>,
        <button
          key="complete"
          className="btn ok"
          disabled={hasNoWallet}
          onClick={() => setOpenModal('complete')}
        >
          Ghi nhận hoàn thành
        </button>,
      );
    }
    if (isLeader)
      actionButtons.push(
        <button
          key="cancel"
          className="btn ghost"
          style={{ color: 'var(--brick-ink)' }}
          disabled={hasNoWallet}
          onClick={() => setOpenModal('cancel')}
        >
          Hủy nhiệm vụ
        </button>,
      );
  }

  const tabs = [
    ['content', 'Nội dung'],
    ...(isLeader ? [['submissions', 'Bài nộp']] : []),
    ['chain', `Lịch sử blockchain${chainHistory?.items ? ` (${chainHistory.items.length})` : ''}`],
  ];

  return (
    <>
      {backLink}
      <div className="head" style={{ marginTop: 14 }}>
        <div>
          <div className="row" style={{ marginBottom: 6 }}>
            <Stamp level={task.classification} />
            <Pill status={task.status} />
            {isOverdue(task) && <span className="flag">Quá hạn</span>}
            {task.chainTaskId !== null && <span className="small muted">#{task.chainTaskId} trên chain</span>}
          </div>
          <h1>{detail.title}</h1>
          <div className="muted small" style={{ marginTop: 4 }}>
            Giao bởi {leaderName} · {formatDateTime(task.createdAt)} · hạn chót{' '}
            {formatDeadline(task.deadline)}
            {task.reworkCount > 0 ? ` · đã yêu cầu làm lại ${task.reworkCount} lần` : ''}
          </div>
        </div>
        <div className="row">{actionButtons}</div>
      </div>

      {hasNoWallet && !isClosed && (
        <div className="note warn" style={{ marginBottom: 12 }}>
          Ví của bạn chưa liên kết nên chưa thao tác được. Vào Hồ sơ để liên kết.
        </div>
      )}
      {task.status === 'PENDING_CHAIN' && (
        <div className="note warn" style={{ marginBottom: 12 }}>
          Nhiệm vụ đang chờ blockchain xác nhận. Nếu giao dịch không được ký trong 15 phút, bản nháp này tự bị
          xóa.
        </div>
      )}
      {isSubmitter && task.status === 'SUBMITTED' && (
        <div className="note lock" style={{ marginBottom: 12 }}>
          Bạn đã nộp bài. Nội dung được mã hóa bằng khóa công khai của Lãnh đạo nên chỉ Lãnh đạo đọc được, kể
          cả bạn cũng không xem lại được.
        </div>
      )}

      <div className="detail">
        <div className="card">
          <div className="tabs" role="tablist" aria-label="Nội dung nhiệm vụ">
            {tabs.map(([tabKey, tabLabel]) => (
              <button
                key={tabKey}
                role="tab"
                aria-selected={activeTab === tabKey}
                onClick={() => setActiveTab(tabKey)}
              >
                {tabLabel}
              </button>
            ))}
          </div>

          {activeTab === 'content' && (
            <div role="tabpanel">
              <div className="note lock" style={{ marginBottom: 12 }}>
                Đã giải mã trên trình duyệt bằng khóa nhiệm vụ. Server chỉ lưu bản mã.
              </div>
              <p style={{ whiteSpace: 'pre-wrap' }}>{detail.description}</p>

              {detail.attachments.length > 0 && (
                <>
                  <h3 style={{ marginTop: 16 }}>File đính kèm</h3>
                  <div className="row">
                    {detail.attachments.map(attachment => (
                      <button
                        key={attachment.id}
                        type="button"
                        className="btn ghost sm"
                        disabled={!attachment.meta}
                        onClick={() => downloadFormFile(attachment)}
                      >
                        {attachment.meta?.name ?? 'File không giải mã được'}
                      </button>
                    ))}
                  </div>
                </>
              )}

              {task.chainTaskId !== null && (
                <div className="row" style={{ justifyContent: 'space-between', marginTop: 16 }}>
                  <span className="small">
                    formHash <span className="mono muted">{shorten(task.formHash, 10, 8)}</span>
                  </span>
                  <button
                    type="button"
                    className="btn ghost sm"
                    onClick={() => runIntegrityCheck('form', events => verifyTaskForm(task, { events }))}
                  >
                    Xác minh toàn vẹn
                  </button>
                </div>
              )}
              <IntegrityResult result={integrityResults.form} />

              {detail.feedbacks.length > 0 && (
                <>
                  <h3 style={{ marginTop: 18 }}>Phản hồi “không thực hiện được”</h3>
                  {detail.feedbacks.map(feedback => (
                    <div className="ver" key={feedback.id}>
                      <div className="small muted">{formatDateTime(feedback.createdAt)}</div>
                      <p style={{ whiteSpace: 'pre-wrap', margin: '6px 0' }}>
                        {feedback.reason ?? <span className="bad-t">Không giải mã được.</span>}
                      </p>
                      <button
                        type="button"
                        className="btn ghost sm"
                        onClick={() =>
                          runIntegrityCheck(`feedback-${feedback.id}`, events =>
                            verifyReason(feedback.encReason, events),
                          )
                        }
                      >
                        Xác minh toàn vẹn
                      </button>{' '}
                      <IntegrityResult result={integrityResults[`feedback-${feedback.id}`]} />
                    </div>
                  ))}
                </>
              )}
            </div>
          )}

          {activeTab === 'submissions' && isLeader && (
            <div role="tabpanel">
              <SubmissionsTab
                task={task}
                onIntegrityCheck={runIntegrityCheck}
                integrityResults={integrityResults}
              />
            </div>
          )}

          {activeTab === 'chain' && (
            <div role="tabpanel">
              <ChainHistoryTab task={task} chainHistory={chainHistory} />
            </div>
          )}
        </div>

        <TaskChat
          task={task}
          taskKey={detail.taskKey}
          myUserId={user.id}
          isClosed={isClosed}
          chatDigest={
            chainHistory?.items?.find(
              chainEvent => chainEvent.action === 'Complete' || chainEvent.action === 'Cancel',
            )?.dataHash
          }
        />
      </div>

      {openModal === 'feedback' && (
        <ReasonModal
          title="Báo không thực hiện được"
          intro="Lãnh đạo sẽ thấy cờ “Có phản hồi” và quyết định hủy hoặc cho làm tiếp."
          label="Lý do"
          confirmText="Gửi và ký giao dịch"
          onClose={() => setOpenModal(null)}
          onConfirm={runFeedback}
        />
      )}
      {openModal === 'rework' && (
        <ReasonModal
          title="Yêu cầu làm lại"
          intro="Nhiệm vụ trở về trạng thái Đang thực hiện."
          label="Cần sửa gì"
          confirmText="Gửi và ký giao dịch"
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
        >
          <p>
            {openModal === 'complete'
              ? `Ghi nhận bài nộp mới nhất là kết quả cuối cùng của “${detail.title}”.`
              : `Hủy nhiệm vụ “${detail.title}”. Form giao và các bài nộp được giữ lại trong kho của bạn.`}
          </p>
          <div className="note bad">
            Toàn bộ chat sẽ bị xóa vĩnh viễn khỏi database. Chỉ còn dấu vân tay chatDigest trên blockchain.
            Không mở lại được.
          </div>
          <div className="acts">
            <button type="button" className="btn ghost" onClick={() => setOpenModal(null)}>
              Quay lại
            </button>
            <button
              type="button"
              className={openModal === 'complete' ? 'btn ok' : 'btn danger'}
              onClick={() => runClose(openModal === 'complete' ? 'Complete' : 'Cancel')}
            >
              {openModal === 'complete' ? 'Ghi nhận và ký giao dịch' : 'Hủy và ký giao dịch'}
            </button>
          </div>
        </Modal>
      )}
      {chainActionModal}
    </>
  );
}
