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
import { useCallback, useEffect, useState } from 'react';
import { api, apiErrorMessage } from '../api/client.js';
import { saveBlobAsFile } from '../tasks/taskCrypto.js';
import { formatDateTime, shorten } from '../labels.js';
import { DataTable } from '../components/DataTable.jsx';

const ANCHOR_COLUMNS = [
  { key: 'index', label: 'Mốc', render: anchor => `#${anchor.index}` },
  { key: 'lastEventId', label: 'Dòng cuối', render: anchor => `#${anchor.lastEventId}` },
  { key: 'eventCount', label: 'Số dòng' },
  {
    key: 'entryHash',
    label: 'Hash dòng cuối',
    className: 'mono',
    render: anchor => <span title={anchor.entryHash}>{shorten(anchor.entryHash, 10, 6)}</span>,
  },
  { key: 'blockNumber', label: 'Block' },
  {
    key: 'txHash',
    label: 'Giao dịch',
    className: 'mono',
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
    <div className="card" style={{ marginTop: 14 }}>
      <h3>4. Neo lên blockchain</h3>
      <p className="small muted">
        Server ghi đầu chuỗi lên contract trên chain Anvil
        {overview?.anchorIntervalMinutes > 0
          ? `, tự động mỗi ${overview.anchorIntervalMinutes} phút nếu có dòng mới`
          : ''}
        . Mốc đã ghi lên chain thì chỉ thêm được, không sửa hay xóa được, kể cả người nắm database.
      </p>
      {overviewError && (
        <div className="note bad" role="alert">
          {overviewError}
        </div>
      )}
      {overview && (
        <p className="small">
          Chain {overview.chainId}, block {overview.blockNumber}. Contract{' '}
          <span className="mono" title={overview.contractAddress}>
            {shorten(overview.contractAddress, 8, 6)}
          </span>
          , {overview.anchorCount} mốc đã neo.
        </p>
      )}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button
          type="button"
          className="btn"
          onClick={anchorNow}
          disabled={anchorResult?.phase === 'running'}
        >
          Neo ngay
        </button>
        <button
          type="button"
          className="btn ghost"
          onClick={verifyWithChain}
          disabled={verifyResult?.phase === 'running'}
        >
          Kiểm với chain
        </button>
      </div>
      <ResultNote result={anchorResult} />
      <ResultNote result={verifyResult} />
      {overview && (
        <div style={{ marginTop: 12 }}>
          <DataTable
            columns={ANCHOR_COLUMNS}
            rows={overview.anchors}
            rowKey={anchor => String(anchor.index)}
            emptyText="Chưa có mốc nào trên chain."
            caption="Các mốc neo mới nhất trên chain"
          />
        </div>
      )}
    </div>
  );
}

function ResultNote({ result }) {
  if (!result) return null;
  if (result.phase === 'running') return <p className="small muted">Đang kiểm…</p>;
  return (
    <div className={result.ok ? 'note lock' : 'note bad'} role="status" style={{ marginTop: 10 }}>
      {result.message}
    </div>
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
    <>
      <div className="head">
        <div>
          <h1>Toàn vẹn nhật ký</h1>
          <div className="muted">Chỉ có số dòng và hash, không có nội dung nhiệm vụ.</div>
        </div>
      </div>

      <div className="card" style={{ marginBottom: 14 }}>
        <h3>1. Kiểm chuỗi hash</h3>
        <p className="small muted">
          Mỗi dòng nhật ký móc vào hash của dòng trước. Sửa, xóa hay chèn một dòng là chuỗi đứt đúng chỗ đó.
        </p>
        <button type="button" className="btn" onClick={verifyChain}>
          Kiểm cả chuỗi
        </button>
        <ResultNote result={chainResult} />
      </div>

      <div className="card" style={{ marginBottom: 14 }}>
        <h3>2. Xuất mốc neo</h3>
        <p className="small muted">
          Người có quyền root trên database có thể sửa một dòng rồi tính lại cả chuỗi cho liền. Mốc neo là bản
          sao đầu chuỗi có chữ ký server, cất ngoài máy chủ, để phát hiện việc đó. Nên xuất định kỳ (hoặc đặt
          lịch lệnh <span className="mono">npm run anchor:export -w server</span>).
        </p>
        <button type="button" className="btn" onClick={exportAnchor}>
          Tải mốc neo
        </button>
        <ResultNote result={anchorExportResult} />
      </div>

      <div className="card">
        <h3>3. Nạp mốc neo cũ để so</h3>
        <p className="small muted">
          Khớp nghĩa là mọi dòng tới mốc đó chưa bị đổi kể từ lúc xuất. Không khớp là lịch sử đã bị viết lại.
        </p>
        <label className="btn ghost">
          Chọn file mốc neo…
          <input type="file" accept="application/json,.json" onChange={verifyAnchorFile} hidden />
        </label>
        <ResultNote result={anchorVerifyResult} />
      </div>

      <ChainAnchorCard />
    </>
  );
}
