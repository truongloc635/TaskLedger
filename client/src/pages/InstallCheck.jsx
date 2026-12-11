// Trang kiểm tra cài đặt (gói M01), giữ lại ở đường dẫn /kiem-tra để kiểm môi trường khi cài máy mới.
import { useEffect, useState } from 'react';
import { CLEARANCE_LABEL, sha256Hex, canonicalJson } from '@taskledger/shared';

// Vector chuẩn: SHA-256("abc"). Trình duyệt phải ra đúng giá trị này, giống Node (M01-R05).
const ABC_SHA256 = '0xba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
// Hash của canonicalJson một object tiếng Việt, tính sẵn bằng Node (shared/test/hash.test.js).
const SAMPLE = { title: 'Nhiệm vụ Tuyệt mật', b: [2, 1], a: null };
const SAMPLE_SHA256 = '0xc1b000305ae607ab3c5df357438d27a8f7aad65448c6df26204b4ed3404be8d7';

function Row({ label, ok, detail }) {
  return (
    <tr>
      <td>{label}</td>
      <td className={ok ? 'ok-t' : 'bad-t'}>{ok ? 'OK' : 'LỖI'}</td>
      <td className="muted">{detail}</td>
    </tr>
  );
}

export function InstallCheck() {
  const [health, setHealth] = useState(null);
  const [err, setErr] = useState('');
  const [wallet, setWallet] = useState({ has: typeof window.ethereum !== 'undefined', chainId: null });
  const [hashOk, setHashOk] = useState(null);

  useEffect(() => {
    Promise.all([sha256Hex('abc'), sha256Hex(canonicalJson(SAMPLE))])
      .then(([a, b]) => setHashOk(a === ABC_SHA256 && b === SAMPLE_SHA256))
      .catch(() => setHashOk(false));
  }, []);

  const load = () => {
    setErr('');
    fetch('/api/v1/health')
      .then(r => r.json())
      .then(setHealth)
      .catch(() => setErr('Không gọi được server. Server đã chạy chưa (npm run dev)?'));
    if (window.ethereum)
      window.ethereum
        .request({ method: 'eth_chainId' })
        .then(id => setWallet({ has: true, chainId: parseInt(id, 16) }));
  };
  useEffect(load, []);

  return (
    <main className="main" style={{ margin: '0 auto' }}>
      <h1>
        Task<span>Ledger</span>
      </h1>
      <p className="muted">
        Trang kiểm tra cài đặt. Đủ 6 dòng OK là môi trường đã sẵn sàng để bắt đầu các gói việc.
      </p>
      {err && <p className="note bad">{err}</p>}
      <table>
        <tbody>
          <Row label="Server" ok={!!health} detail="https://localhost:8443" />
          <Row label="MySQL" ok={health?.db} detail="npm run db:up, rồi npm run db:password nếu lỗi" />
          <Row
            label="Blockchain"
            ok={health?.chainInfo?.node}
            detail={health?.chainInfo?.node ? 'block ' + health.chainInfo.block : 'npm run chain'}
          />
          <Row
            label="Contract"
            ok={health?.chainInfo?.contract}
            detail={health?.chainInfo?.address || 'npm run deploy'}
          />
          <Row
            label="Mã hóa trình duyệt"
            ok={hashOk}
            detail="Web Crypto SHA-256 và canonicalJson khớp với Node"
          />
          <Row
            label="MetaMask"
            ok={wallet.has && wallet.chainId === 31337}
            detail={
              !wallet.has
                ? 'Chưa cài tiện ích MetaMask'
                : wallet.chainId === 31337
                  ? 'Mạng Hardhat 31337'
                  : 'Chuyển MetaMask sang mạng Hardhat (chain ID 31337), xem README mục 4'
            }
          />
        </tbody>
      </table>
      <p>
        <button onClick={load}>Kiểm tra lại</button>
      </p>
      <p className="muted">
        Bản mẫu giao diện cần làm theo: <a href="/prototype.html">/prototype.html</a>. Cấp mật dùng chung:{' '}
        {Object.values(CLEARANCE_LABEL).join(', ')}.
      </p>
    </main>
  );
}
