// Trang "Bản sao phi tập trung" của Quản trị viên (A GĐ4 bản sao).
//
// Server đóng nhật ký nhiệm vụ thành từng gói (bản mã, có chữ ký server), đưa lên mạng IPFS riêng. Node
// follower đặt ở máy của bên khác kéo gói về, kiểm rồi ghim, không bao giờ gỡ. Máy chủ bị xóa trắng thì
// dựng lại từ các gói đó (npm run replica:restore, docs/07 mục 12).
//
// Trang này cho Quản trị viên thấy:
//   1. node IPFS của server có chạy không, đang nối với bao nhiêu node khác (0 là chưa có bản sao nào
//      ngoài server: cảnh báo);
//   2. còn bao nhiêu dòng nhật ký CHƯA có trong gói nào (phần sẽ mất nếu máy chủ bị xóa ngay lúc này);
//   3. nút "Đóng gói ngay", và các gói gần nhất (CID để đối chiếu với follower).
//
// Như trang "Toàn vẹn nhật ký": chỉ có số dòng, hash, CID; không có nội dung nhiệm vụ nào.
// Trang KHÔNG biết follower kiểm có đạt không (follower không báo về server, cố ý: kẻ chiếm server không
// được tắt hay giả tín hiệu đó). Cảnh báo của follower nằm ở máy follower (deploy/replica-follower).
import { useCallback, useEffect, useState } from 'react';
import { api, apiErrorMessage } from '../api/client.js';
import { formatDateTime, shorten } from '../labels.js';
import { DataTable } from '../components/DataTable.jsx';
import { Icon } from '../components/Icon.jsx';
import { Notice } from '../components/Notice.jsx';
import { PageHeader } from '../components/PageHeader.jsx';

const FILE_PROBLEM_LABEL = {
  MISSING: 'mất trên đĩa',
  HASH_MISMATCH: 'bị sửa trên đĩa (SHA-256 không khớp)',
};

const formatBytes = bytes =>
  bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;

const BUNDLE_COLUMNS = [
  { key: 'seq', label: 'Gói', render: bundle => `#${bundle.seq}` },
  {
    key: 'range',
    label: 'Dòng nhật ký',
    render: bundle => `#${bundle.fromEventId} – #${bundle.lastEventId}`,
  },
  { key: 'eventCount', label: 'Tổng số dòng' },
  {
    key: 'cid',
    label: 'CID',
    className: 'font-mono text-mono-sm',
    render: bundle => <span title={bundle.cid}>{shorten(bundle.cid, 12, 6)}</span>,
  },
  { key: 'sizeBytes', label: 'Kích thước', render: bundle => formatBytes(bundle.sizeBytes) },
  { key: 'createdAt', label: 'Lúc đóng', render: bundle => formatDateTime(bundle.createdAt) },
];

/** Một ô số liệu: nhãn, giá trị lớn, dòng giải thích nhỏ. */
function ReplicaStat({ label, value, hint, icon, tone }) {
  return (
    <article className="panel-card flex flex-col gap-sm p-lg">
      <header className="flex items-center justify-between gap-sm">
        <h3 className="font-title text-title-sm text-on-surface-secondary">{label}</h3>
        <span className={`inline-flex h-9 w-9 items-center justify-center rounded-sm ${tone}`}>
          <Icon name={icon} className="text-headline-md" />
        </span>
      </header>
      <p className="font-kpi text-kpi-lg tabular-nums text-on-surface">{value}</p>
      <p className="field-hint">{hint}</p>
    </article>
  );
}

/** Kết quả bấm "Đóng gói ngay": câu chính, rồi lý do dừng (rẽ nhánh, chuỗi đứt), rồi file có vấn đề. */
function PublishResult({ result }) {
  if (!result) return null;
  if (result.phase === 'running') return <p className="field-hint">Đang đóng gói…</p>;
  if (!result.ok) return <Notice tone="bad">{result.message}</Notice>;
  return (
    <div className="flex flex-col gap-sm">
      <Notice tone="ok">{result.message}</Notice>
      {result.stoppedBy && (
        <Notice tone="bad" title={`Dừng đóng gói: ${result.stoppedBy.reason}`}>
          {result.stoppedBy.message}
        </Notice>
      )}
      {result.fileProblems?.length > 0 && (
        <Notice tone="warn" title={`${result.fileProblems.length} file không có bản sao`}>
          <ul className="list-disc pl-lg">
            {result.fileProblems.map(file => (
              <li key={file.attachmentId}>
                <span className="font-mono text-mono-sm">{shorten(file.attachmentId, 8, 4)}</span>:{' '}
                {FILE_PROBLEM_LABEL[file.status] ?? file.status}
              </li>
            ))}
          </ul>
        </Notice>
      )}
    </div>
  );
}

export function AdminReplicaPage() {
  const [status, setStatus] = useState(null);
  const [statusError, setStatusError] = useState('');
  const [publishResult, setPublishResult] = useState(null);

  const loadStatus = useCallback(async () => {
    try {
      const { data } = await api.get('/admin/replica');
      setStatus(data);
      setStatusError('');
    } catch (error) {
      setStatus(null);
      setStatusError(apiErrorMessage(error));
    }
  }, []);

  useEffect(() => {
    loadStatus();
  }, [loadStatus]);

  const publishNow = async () => {
    setPublishResult({ phase: 'running' });
    try {
      const { data } = await api.post('/admin/replica/publish');
      // "Không có dòng mới" là bình thường; rẽ nhánh hay chuỗi đứt mà chưa đưa được gói nào là lỗi
      const ok = data.published || data.reason === 'NOTHING_NEW';
      setPublishResult({ ok, ...data });
      await loadStatus();
    } catch (error) {
      setPublishResult({ ok: false, message: apiErrorMessage(error) });
    }
  };

  const node = status?.node;
  const latestBundle = status?.bundles[0] ?? null;
  const hasNoPeer = node?.available && node.connectedPeers === 0;

  return (
    <div className="flex flex-col gap-xl">
      <PageHeader
        eyebrow="Quản trị hệ thống"
        title="Bản sao phi tập trung"
        subtitle="Nhật ký nhiệm vụ được đóng gói lên mạng IPFS riêng, node của bên khác giữ bản sao."
        actions={
          <button
            type="button"
            className="btn-primary btn-sm"
            onClick={publishNow}
            disabled={publishResult?.phase === 'running'}
          >
            <Icon name="send" className="text-body-md" />
            Đóng gói ngay
          </button>
        }
      />

      {statusError && <Notice tone="bad">{statusError}</Notice>}
      {node && !node.available && (
        <Notice tone="bad" title="Node IPFS của server không chạy">
          Chưa đóng gói được. Nhiệm vụ vẫn chạy bình thường; các dòng mới sẽ được đóng gói khi node chạy lại.
        </Notice>
      )}
      {hasNoPeer && (
        <Notice tone="warn" title="Chưa nối với node nào khác">
          Gói chỉ đang nằm trên chính máy chủ này: máy chủ mất dữ liệu thì mất cả bản sao. Kiểm follower và
          cổng 4001 (docs/07 mục 11).
        </Notice>
      )}
      <PublishResult result={publishResult} />

      {status && (
        <section className="grid grid-cols-1 gap-lg sm:grid-cols-3" aria-label="Tình trạng bản sao">
          <ReplicaStat
            label="Node đang nối"
            value={node.available ? node.connectedPeers : '—'}
            hint={node.available ? `Mã node ${shorten(node.peerId, 8, 6)}` : 'Node IPFS không chạy'}
            icon="lan"
            tone="bg-sky-surface text-sky"
          />
          <ReplicaStat
            label="Gói đã đưa lên"
            value={latestBundle ? latestBundle.seq : 0}
            hint={
              latestBundle
                ? `Tới dòng #${latestBundle.lastEventId}, lúc ${formatDateTime(latestBundle.createdAt)}`
                : 'Chưa có gói nào'
            }
            icon="inventory_2"
            tone="bg-violet-surface text-violet"
          />
          <ReplicaStat
            label="Dòng chưa có bản sao"
            value={status.eventsNotReplicated}
            hint={
              status.intervalMinutes > 0
                ? `Tự đóng gói mỗi ${status.intervalMinutes} phút nếu có dòng mới`
                : 'Không tự đóng gói: bấm "Đóng gói ngay"'
            }
            icon="pending_actions"
            tone={
              status.eventsNotReplicated > 0
                ? 'bg-amber-surface text-amber-dark'
                : 'bg-emerald-surface text-emerald-dark'
            }
          />
        </section>
      )}

      {status && (
        <section className="panel-card flex flex-col gap-md p-lg">
          <h2 className="section-title">Các gói gần nhất</h2>
          <p className="field-hint">
            Mỗi gói móc vào gói trước bằng CID và hash dòng cuối. Đối chiếu CID gói mới nhất với file trạng
            thái của follower: trùng nghĩa là follower đang giữ đủ.
          </p>
          <DataTable
            columns={BUNDLE_COLUMNS}
            rows={status.bundles}
            rowKey={bundle => String(bundle.seq)}
            emptyText="Chưa có gói nào."
            caption="Các gói bản sao gần nhất"
          />
        </section>
      )}

      <section className="panel-card flex flex-col gap-md p-lg">
        <h2 className="section-title">Follower kiểm gì, khi nào dùng bản sao</h2>
        <ul className="flex list-disc flex-col gap-xs pl-lg font-body text-body-sm text-on-surface">
          <li>
            Mỗi gói: chuỗi hash liền, chữ ký server, nối đúng gói trước, chữ ký người làm trên từng hành động,
            khóa ký của từng người không bị đổi lén, SHA-256 từng file. Sai một thứ là follower ngừng nhận và
            giữ bản cũ làm bằng chứng.
          </li>
          <li>Follower chỉ ghim thêm, không bao giờ gỡ: xóa trên máy chủ không lan sang follower.</li>
          <li>Bản sao không có chat, mật khẩu, bí mật 2FA (cố ý). Nội dung nhiệm vụ ở dạng bản mã.</li>
          <li>
            Máy chủ mất dữ liệu: dựng lại bằng{' '}
            <code className="font-mono text-mono-sm">npm run replica:restore</code> (docs/07 mục 12).
          </li>
        </ul>
      </section>
    </div>
  );
}
