// Tab "Kiểm tra toàn vẹn" ở trang chi tiết nhiệm vụ (A GĐ7).
//
// Chạy ba phép kiểm của tasks/integrityAudit.js trên TỪNG dòng nhật ký của nhiệm vụ: hash dòng, chữ ký
// của người làm, và biên nhận server đã cấp cho mình. Mọi phép tính chạy trên trình duyệt; server chỉ
// đưa dữ liệu thô, không đưa kết luận "ok" nào, vì nếu server đã bị chiếm thì kết luận của nó vô nghĩa.
import { useCallback, useEffect, useState } from 'react';
import { apiErrorMessage } from '../api/client.js';
import { DataTable } from './DataTable.jsx';
import { Notice } from './Notice.jsx';
import { ACTION_LABEL, formatDateTime, shorten } from '../labels.js';
import { readTaskHistory } from '../tasks/integrity.js';
import { auditTaskHistory } from '../tasks/integrityAudit.js';
import { listReceiptsForTask, loadServerKey } from '../tasks/receipts.js';
import { saveBlobAsFile } from '../tasks/taskCrypto.js';

const SIGNATURE_TEXT = {
  ok: ['text-emerald-dark', 'Đúng chữ ký'],
  bad: ['font-title text-crimson-dark', 'SAI chữ ký'],
  unsigned: ['text-on-surface-secondary', 'Chưa ký (trước GĐ6)'],
  'no-key': ['font-title text-crimson-dark', 'Không có khóa để kiểm'],
};
const RECEIPT_TEXT = {
  none: ['text-on-surface-secondary', 'Không có'],
  ok: ['text-emerald-dark', 'Khớp'],
  rewritten: ['font-title text-crimson-dark', 'BỊ VIẾT LẠI'],
  'bad-signature': ['font-title text-crimson-dark', 'Biên nhận bị sửa'],
  'unknown-key': ['font-title text-crimson-dark', 'Khóa lạ'],
};

const StatusText = ({ entry }) => <span className={`font-body text-body-sm ${entry[0]}`}>{entry[1]}</span>;

export function IntegrityTab({ taskId, myUserId }) {
  const [auditState, setAuditState] = useState({ phase: 'running' });

  const runAudit = useCallback(async () => {
    setAuditState({ phase: 'running' });
    try {
      // Đọc nhật ký MỚI mỗi lần kiểm, không dùng bản đã tải lúc mở trang.
      const [history, serverKey] = await Promise.all([readTaskHistory(taskId), loadServerKey()]);
      const receipts = listReceiptsForTask(myUserId, taskId);
      const result = await auditTaskHistory({
        taskId,
        history,
        receipts,
        trustedServerKey: serverKey.pinnedKey, // kiểm bằng khóa ĐÃ GHI NHỚ, không phải khóa server vừa đưa
      });
      setAuditState({ phase: 'done', history, receipts, serverKey, result });
    } catch (error) {
      setAuditState({ phase: 'error', message: apiErrorMessage(error) });
    }
  }, [taskId, myUserId]);

  useEffect(() => {
    runAudit();
  }, [runAudit]);

  if (auditState.phase === 'running')
    return <p className="field-hint">Đang tự tính lại hash và kiểm chữ ký…</p>;
  if (auditState.phase === 'error') return <Notice tone="bad">{auditState.message}</Notice>;

  const { history, receipts, serverKey, result } = auditState;
  const rowResultById = new Map(result.rows.map(rowResult => [rowResult.eventId, rowResult]));
  const receiptProblems = result.receipts.filter(receiptResult => receiptResult.status !== 'ok');

  const downloadReceipts = () =>
    saveBlobAsFile(
      new Blob([JSON.stringify({ taskId, serverKey: serverKey.pinnedKey, receipts }, null, 2)], {
        type: 'application/json',
      }),
      `bien-nhan-${taskId}.json`,
    );

  return (
    <>
      <p className="field-hint">
        Trình duyệt tự kiểm từng dòng nhật ký: <b>hash dòng</b> (cột nào bị sửa trong database là lệch),{' '}
        <b>chữ ký người làm</b> (dòng không do chính người đó làm là sai) và <b>biên nhận</b> server đã cấp
        cho bạn lúc thao tác (lịch sử bị viết lại sau đó là lệch, kể cả khi người sửa đã tính lại cả chuỗi).
      </p>

      {serverKey.pinStatus === 'changed' && (
        <Notice tone="bad">
          Khóa của server đã đổi so với lần đầu bạn dùng (đã ghi nhớ{' '}
          {shorten(serverKey.pinnedKey.keyId, 10, 6)}, nay là {shorten(serverKey.keyId, 10, 6)}). Biên nhận
          vẫn được kiểm bằng khóa cũ. Hãy báo Quản trị viên.
        </Notice>
      )}

      <div role="status">
        <Notice tone={result.ok ? 'ok' : 'bad'} icon={result.ok ? 'verified' : 'gpp_bad'}>
          {result.ok
            ? `Toàn vẹn: ${history.length} dòng nhật ký đều khớp, ${receipts.length} biên nhận đều khớp.`
            : 'Phát hiện sai lệch: xem các dòng đánh dấu đỏ bên dưới.'}
        </Notice>
      </div>

      {receiptProblems.length > 0 && (
        <ul className="flex list-disc flex-col gap-xs pl-lg">
          {receiptProblems.map(receiptResult => (
            <li key={receiptResult.eventId} className="font-body text-body-sm text-crimson-dark">
              {receiptResult.message}
            </li>
          ))}
        </ul>
      )}

      <DataTable
        caption="Kết quả kiểm từng dòng nhật ký"
        rowKey={historyItem => historyItem.id}
        rows={history}
        columns={[
          {
            key: 'id',
            label: '#',
            className: 'font-mono text-mono-sm',
            render: historyItem => historyItem.id,
          },
          { key: 'action', label: 'Hành động', render: historyItem => ACTION_LABEL[historyItem.action] },
          {
            key: 'actor',
            label: 'Người làm',
            render: historyItem => (
              <>
                {historyItem.actorName ?? 'Tài khoản đã bị xóa'}
                <div className="font-label text-label-sm tabular-nums text-on-surface-secondary">
                  {formatDateTime(historyItem.at)}
                </div>
              </>
            ),
          },
          {
            key: 'hash',
            label: 'Hash dòng',
            render: historyItem =>
              rowResultById.get(historyItem.id).hashOk ? (
                <span className="font-mono text-mono-sm text-emerald-dark">
                  {shorten(historyItem.entryHash)}
                </span>
              ) : (
                <span className="font-title text-title-sm text-crimson-dark">LỆCH</span>
              ),
          },
          {
            key: 'signature',
            label: 'Chữ ký người làm',
            render: historyItem => (
              <StatusText entry={SIGNATURE_TEXT[rowResultById.get(historyItem.id).signatureStatus]} />
            ),
          },
          {
            key: 'receipt',
            label: 'Biên nhận của bạn',
            render: historyItem => (
              <StatusText entry={RECEIPT_TEXT[rowResultById.get(historyItem.id).receiptStatus]} />
            ),
          },
        ]}
      />

      <div className="flex flex-wrap items-center justify-between gap-sm border-t border-outline pt-sm">
        <span className="font-label text-label-md text-on-surface-secondary">
          Khóa server{' '}
          <span className="font-mono text-mono-sm">{shorten(serverKey.pinnedKey.keyId, 10, 6)}</span>
          {serverKey.pinStatus === 'new' && ' (vừa ghi nhớ lần đầu)'}
        </span>
        <span className="flex items-center gap-sm">
          <button
            type="button"
            className="btn-secondary btn-sm"
            onClick={downloadReceipts}
            disabled={receipts.length === 0}
          >
            Tải biên nhận ({receipts.length})
          </button>
          <button type="button" className="btn-primary btn-sm" onClick={runAudit}>
            Kiểm lại
          </button>
        </span>
      </div>
    </>
  );
}
