// Trang "Toàn vẹn nhật ký" của Quản trị viên (A GĐ5 + GĐ7).
//
//   1. Kiểm cả chuỗi hash của nhật ký nhiệm vụ (GĐ5): có dòng nào bị sửa, xóa, chèn không.
//   2. Xuất mốc neo (GĐ7): tải về file "đầu chuỗi lúc này", có chữ ký server. CẤT FILE Ở NƠI KHÁC máy
//      chủ: đó là bản sao duy nhất người có root trên database không sửa được.
//   3. Nạp lại một mốc neo cũ: server so với dữ liệu hiện tại. Khớp nghĩa là mọi dòng tới mốc đó chưa
//      bị đổi, kể cả khi ai đó đã tính lại cả chuỗi (điều phép kiểm 1 không bắt được).
//   4. Neo lên blockchain (GĐ3 microservice): server ghi đầu chuỗi lên contract AnchorRegistry trên chain
//      Anvil, tự động định kỳ hoặc khi bấm nút. Khác file mốc neo ở mục 2: không ai phải nhớ cất file,
//      và mốc trên chain thì người nắm database không sửa được. Nút "Kiểm với chain" so MỌI mốc đã neo.
//
// Trang chỉ có số dòng và hash, không có nội dung nhiệm vụ nào (Quản trị viên không được xem nhiệm vụ).
// Giao diện 2.0 theo bản mẫu sc_17: mỗi phép kiểm một thẻ đánh số.
import { useCallback, useEffect, useState } from 'react';
import { api, apiErrorMessage } from '../api/client.js';
import { saveBlobAsFile } from '../tasks/taskCrypto.js';
import { formatDateTime, shorten } from '../labels.js';
import { DataTable } from '../components/DataTable.jsx';
import { Icon } from '../components/Icon.jsx';
import { Notice } from '../components/Notice.jsx';
import { PageHeader } from '../components/PageHeader.jsx';

const ANCHOR_COLUMNS = [
  { key: 'index', label: 'Mốc', render: anchor => `#${anchor.index}` },
  { key: 'lastEventId', label: 'Dòng cuối', render: anchor => `#${anchor.lastEventId}` },
  { key: 'eventCount', label: 'Số dòng' },
  {
    key: 'entryHash',
    label: 'Hash dòng cuối',
    className: 'font-mono text-mono-sm',
    render: anchor => <span title={anchor.entryHash}>{shorten(anchor.entryHash, 10, 6)}</span>,
  },
  { key: 'blockNumber', label: 'Block' },
  {
    key: 'txHash',
    label: 'Giao dịch',
    className: 'font-mono text-mono-sm',
    render: anchor => <span title={anchor.txHash}>{shorten(anchor.txHash, 10, 6)}</span>,
  },
  {
    key: 'anchoredAt',
    label: 'Lúc neo',
    render: anchor => (anchor.anchoredAt ? formatDateTime(anchor.anchoredAt) : ''),
  },
];

/** Mục 4: trạng thái chain, nút neo ngay, nút kiểm với chain, bảng các mốc mới nhất. */
function ChainAnchorCard() {
  const [overview, setOverview] = useState(null);
  const [overviewError, setOverviewError] = useState('');
  const [anchorResult, setAnchorResult] = useState(null);
  const [verifyResult, setVerifyResult] = useState(null);

  const loadOverview = useCallback(async () => {
    try {
      const { data } = await api.get('/admin/ledger');
      setOverview(data);
      setOverviewError('');
    } catch (error) {
      setOverview(null);
      setOverviewError(apiErrorMessage(error));
    }
  }, []);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  const anchorNow = async () => {
    setAnchorResult({ phase: 'running' });
    try {
      const { data } = await api.post('/admin/ledger/anchor');
      // "Không có dòng mới" không phải lỗi: hiện dạng thông báo bình thường
      setAnchorResult({ ok: data.anchored || data.reason === 'NOTHING_NEW', message: data.message });
      await loadOverview();
    } catch (error) {
      setAnchorResult({ ok: false, message: apiErrorMessage(error) });
    }
  };

  const verifyWithChain = async () => {
    setVerifyResult({ phase: 'running' });
    try {
      const { data } = await api.get('/admin/ledger/verify');
      setVerifyResult({ ok: data.ok, message: data.message });
    } catch (error) {
      setVerifyResult({ ok: false, message: apiErrorMessage(error) });
    }
  };

  return (
    <IntegrityCard
      step="04"
      icon="link"
      title="Neo lên blockchain"
      description={
        <>
          Server ghi đầu chuỗi lên contract trên chain Anvil
          {overview?.anchorIntervalMinutes > 0
            ? `, tự động mỗi ${overview.anchorIntervalMinutes} phút nếu có dòng mới`
            : ''}
          . Mốc đã ghi lên chain thì chỉ thêm được, không sửa hay xóa được, kể cả người nắm database.
        </>
      }
    >
      {overviewError && <Notice tone="bad">{overviewError}</Notice>}
      {overview && (
        <dl className="grid grid-cols-2 gap-sm rounded-md border border-outline bg-surface-canvas p-md sm:grid-cols-4">
          <div className="flex flex-col">
            <dt className="font-label text-label-sm text-on-surface-secondary">Chain</dt>
            <dd className="font-mono text-mono-sm text-on-surface">{overview.chainId}</dd>
          </div>
          <div className="flex flex-col">
            <dt className="font-label text-label-sm text-on-surface-secondary">Block</dt>
            <dd className="font-mono text-mono-sm text-on-surface">{overview.blockNumber}</dd>
          </div>
          <div className="flex flex-col">
            <dt className="font-label text-label-sm text-on-surface-secondary">Contract</dt>
            <dd className="font-mono text-mono-sm text-on-surface" title={overview.contractAddress}>
              {shorten(overview.contractAddress, 8, 6)}
            </dd>
          </div>
          <div className="flex flex-col">
            <dt className="font-label text-label-sm text-on-surface-secondary">Đã neo</dt>
            <dd className="font-mono text-mono-sm text-on-surface">{overview.anchorCount} mốc</dd>
          </div>
        </dl>
      )}
      <div className="flex flex-wrap gap-sm">
        <button
          type="button"
          className="btn-primary btn-sm"
          onClick={anchorNow}
          disabled={anchorResult?.phase === 'running'}
        >
          <Icon name="anchor" className="text-body-md" />
          Neo ngay
        </button>
        <button
          type="button"
          className="btn-secondary btn-sm"
          onClick={verifyWithChain}
          disabled={verifyResult?.phase === 'running'}
        >
          <Icon name="fact_check" className="text-body-md" />
          Kiểm với chain
        </button>
      </div>
      <ResultNote result={anchorResult} />
      <ResultNote result={verifyResult} />
      {overview && (
        <DataTable
          columns={ANCHOR_COLUMNS}
          rows={overview.anchors}
          rowKey={anchor => String(anchor.index)}
          emptyText="Chưa có mốc nào trên chain."
          caption="Các mốc neo mới nhất trên chain"
        />
      )}
    </IntegrityCard>
  );
}

/**
 * Kết quả một lần kiểm. Chữ nằm THẲNG trong thẻ có lớp ok/bad (không lồng thêm thẻ con) để test và
 * trình đọc màn hình lấy đúng câu kết quả.
 */
function ResultNote({ result }) {
  if (!result) return null;
  if (result.phase === 'running') return <p className="field-hint">Đang kiểm…</p>;
  return (
    <p
      role="status"
      className={`rounded-sm border p-md font-body text-body-sm ${
        result.ok
          ? 'ok border-emerald-border bg-emerald-surface text-emerald-dark'
          : 'bad border-crimson-border bg-crimson-surface text-crimson-dark'
      }`}
    >
      {result.message}
    </p>
  );
}

/** Một thẻ bước kiểm (bản mẫu sc_17: "01 · Kiểm tra chuỗi Hash"). */
function IntegrityCard({ step, icon, title, description, children }) {
  return (
    <section className="panel-card flex flex-col gap-lg p-xl">
      <header className="flex items-start gap-md">
        <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-sm bg-surface-subtle text-primary">
          <Icon name={icon} className="text-headline-md" />
        </span>
        <div className="flex flex-col gap-xs">
          <h2 className="section-title">
            <span className="font-mono text-on-surface-secondary">{step}</span> · {title}
          </h2>
          <p className="field-hint">{description}</p>
        </div>
      </header>
      {children}
    </section>
  );
}

export function AdminIntegrityPage() {
  const [chainResult, setChainResult] = useState(null);
  const [anchorExportResult, setAnchorExportResult] = useState(null);
  const [anchorVerifyResult, setAnchorVerifyResult] = useState(null);

  const verifyChain = async () => {
    setChainResult({ phase: 'running' });
    try {
      const { data } = await api.get('/admin/task-events/verify');
      setChainResult({
        ok: data.ok,
        message: data.ok
          ? `Chuỗi liền mạch: ${data.checkedCount} dòng, hash đầu chuỗi ${shorten(data.headHash, 10, 8)}.`
          : `Chuỗi ĐỨT ở dòng #${data.brokenAt.id ?? '?'}: ${data.brokenAt.reason}.`,
      });
    } catch (error) {
      setChainResult({ ok: false, message: apiErrorMessage(error) });
    }
  };

  const exportAnchor = async () => {
    setAnchorExportResult({ phase: 'running' });
    try {
      const { data: anchor } = await api.get('/admin/task-events/anchor');
      saveBlobAsFile(
        new Blob([JSON.stringify(anchor, null, 2) + '\n'], { type: 'application/json' }),
        `anchor-${anchor.issuedAt.replace(/[:.]/g, '-')}.json`,
      );
      setAnchorExportResult({
        ok: true,
        message: `Đã tải mốc neo: ${anchor.eventCount} dòng, dòng cuối #${anchor.lastEventId}, lúc ${formatDateTime(anchor.issuedAt)}. Hãy chép file sang nơi khác máy chủ.`,
      });
    } catch (error) {
      setAnchorExportResult({ ok: false, message: apiErrorMessage(error) });
    }
  };

  const verifyAnchorFile = async event => {
    const anchorFile = event.target.files?.[0];
    event.target.value = ''; // cho phép chọn lại đúng file đó lần nữa
    if (!anchorFile) return;
    setAnchorVerifyResult({ phase: 'running' });
    try {
      const anchor = JSON.parse(await anchorFile.text());
      const { data } = await api.post('/admin/task-events/anchor/verify', anchor);
      setAnchorVerifyResult({ ok: data.ok, message: data.message });
    } catch (error) {
      setAnchorVerifyResult({
        ok: false,
        message: error instanceof SyntaxError ? 'File không phải JSON.' : apiErrorMessage(error),
      });
    }
  };

  return (
    <div className="flex flex-col gap-xl">
      <PageHeader
        eyebrow="Quản trị hệ thống"
        title="Toàn vẹn nhật ký"
        subtitle="Chỉ có số dòng và hash, không có nội dung nhiệm vụ."
      />

      <div className="grid grid-cols-1 gap-xl xl:grid-cols-3">
        <IntegrityCard
          step="01"
          icon="link"
          title="Kiểm chuỗi hash"
          description="Mỗi dòng nhật ký móc vào hash của dòng trước. Sửa, xóa hay chèn một dòng là chuỗi đứt đúng chỗ đó."
        >
          <button type="button" className="btn-primary btn-sm w-fit" onClick={verifyChain}>
            Kiểm cả chuỗi
          </button>
          <ResultNote result={chainResult} />
        </IntegrityCard>

        <IntegrityCard
          step="02"
          icon="download"
          title="Xuất mốc neo"
          description={
            <>
              Người có quyền root trên database có thể sửa một dòng rồi tính lại cả chuỗi cho liền. Mốc neo là
              bản sao đầu chuỗi có chữ ký server, cất ngoài máy chủ, để phát hiện việc đó. Nên xuất định kỳ
              (hoặc đặt lịch lệnh{' '}
              <code className="font-mono text-mono-sm">npm run anchor:export -w server</code>
              ).
            </>
          }
        >
          <button type="button" className="btn-primary btn-sm w-fit" onClick={exportAnchor}>
            Tải mốc neo
          </button>
          <ResultNote result={anchorExportResult} />
        </IntegrityCard>

        <IntegrityCard
          step="03"
          icon="upload_file"
          title="Nạp mốc neo cũ để so"
          description="Khớp nghĩa là mọi dòng tới mốc đó chưa bị đổi kể từ lúc xuất. Không khớp là lịch sử đã bị viết lại."
        >
          {/* label bọc input ẩn: bấm nút là mở hộp chọn file. sr-only (không hidden) để vẫn Tab tới được. */}
          <label className="btn-secondary btn-sm w-fit cursor-pointer focus-within:ring-2 focus-within:ring-primary">
            <Icon name="folder_open" className="text-body-md" />
            Chọn file mốc neo…
            <input
              type="file"
              accept="application/json,.json"
              onChange={verifyAnchorFile}
              className="sr-only"
            />
          </label>
          <ResultNote result={anchorVerifyResult} />
        </IntegrityCard>
      </div>

      <ChainAnchorCard />
    </div>
  );
}
