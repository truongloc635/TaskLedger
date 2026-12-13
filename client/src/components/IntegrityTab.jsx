// Tab "Kiểm tra toàn vẹn" ở trang chi tiết nhiệm vụ (A GĐ7).
//
// Chạy ba phép kiểm của tasks/integrityAudit.js trên TỪNG dòng nhật ký của nhiệm vụ: hash dòng, chữ ký
// của người làm, và biên nhận server đã cấp cho mình. Mọi phép tính chạy trên trình duyệt; server chỉ
// đưa dữ liệu thô, không đưa kết luận "ok" nào, vì nếu server đã bị chiếm thì kết luận của nó vô nghĩa.
import { useCallback, useEffect, useState } from 'react';
import { apiErrorMessage } from '../api/client.js';
import { DataTable } from './DataTable.jsx';
import { ACTION_LABEL, formatDateTime, shorten } from '../labels.js';
import { readTaskHistory } from '../tasks/integrity.js';
import { auditTaskHistory } from '../tasks/integrityAudit.js';
import { listReceiptsForTask, loadServerKey } from '../tasks/receipts.js';
import { saveBlobAsFile } from '../tasks/taskCrypto.js';

const SIGNATURE_TEXT = {
  ok: ['ok-t', 'Đúng chữ ký'],
  bad: ['bad-t', 'SAI chữ ký'],
  unsigned: ['muted', 'Chưa ký (trước GĐ6)'],
  'no-key': ['bad-t', 'Không có khóa để kiểm'],
};
const RECEIPT_TEXT = {
  none: ['muted', 'Không có'],
  ok: ['ok-t', 'Khớp'],
  rewritten: ['bad-t', 'BỊ VIẾT LẠI'],
  'bad-signature': ['bad-t', 'Biên nhận bị sửa'],
  'unknown-key': ['bad-t', 'Khóa lạ'],
};

const StatusText = ({ entry }) => <span className={`small ${entry[0]}`}>{entry[1]}</span>;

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

  if (auditState.phase === 'running') return <p className="muted">Đang tự tính lại hash và kiểm chữ ký…</p>;
  if (auditState.phase === 'error') return <div className="note bad">{auditState.message}</div>;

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
      <p className="small muted">
        Trình duyệt tự kiểm từng dòng nhật ký: <b>hash dòng</b> (cột nào bị sửa trong database là lệch),{' '}
        <b>chữ ký người làm</b> (dòng không do chính người đó làm là sai) và <b>biên nhận</b> server đã cấp
        cho bạn lúc thao tác (lịch sử bị viết lại sau đó là lệch, kể cả khi người sửa đã tính lại cả chuỗi).
      </p>

      {serverKey.pinStatus === 'changed' && (
        <div className="note bad" role="alert" style={{ marginBottom: 12 }}>
          Khóa của server đã đổi so với lần đầu bạn dùng (đã ghi nhớ{' '}
          {shorten(serverKey.pinnedKey.keyId, 10, 6)}, nay là {shorten(serverKey.keyId, 10, 6)}). Biên nhận
          vẫn được kiểm bằng khóa cũ. Hãy báo Quản trị viên.
        </div>
      )}

      <div className={result.ok ? 'note lock' : 'note bad'} role="status" style={{ marginBottom: 12 }}>
        {result.ok
          ? `Toàn vẹn: ${history.length} dòng nhật ký đều khớp, ${receipts.length} biên nhận đều khớp.`
          : 'Phát hiện sai lệch: xem các dòng đánh dấu đỏ bên dưới.'}
      </div>

      {receiptProblems.length > 0 && (
        <ul className="small">
          {receiptProblems.map(receiptResult => (
            <li key={receiptResult.eventId} className="bad-t">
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
          { key: 'id', label: '#', className: 'mono', render: historyItem => historyItem.id },
          { key: 'action', label: 'Hành động', render: historyItem => ACTION_LABEL[historyItem.action] },
          {
            key: 'actor',
            label: 'Người làm',
            render: historyItem => (
              <>
                {historyItem.actorName ?? 'Tài khoản đã bị xóa'}
                <div className="small muted">{formatDateTime(historyItem.at)}</div>
              </>
            ),
          },
          {
            key: 'hash',
            label: 'Hash dòng',
            render: historyItem =>
              rowResultById.get(historyItem.id).hashOk ? (
                <span className="small ok-t mono">{shorten(historyItem.entryHash)}</span>
              ) : (
                <span className="small bad-t">LỆCH</span>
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

      <div className="row" style={{ justifyContent: 'space-between', marginTop: 12 }}>
        <span className="small muted">
          Khóa server <span className="mono">{shorten(serverKey.pinnedKey.keyId, 10, 6)}</span>
          {serverKey.pinStatus === 'new' && ' (vừa ghi nhớ lần đầu)'}
        </span>
        <span className="row">
          <button
            type="button"
            className="btn ghost sm"
            onClick={downloadReceipts}
            disabled={receipts.length === 0}
          >
            Tải biên nhận ({receipts.length})
          </button>
          <button type="button" className="btn ghost sm" onClick={runAudit}>
            Kiểm lại
          </button>
        </span>
      </div>
    </>
  );
}
