// Trang kiểm tra cài đặt (gói M01). Gói M07 thay bằng router và 16 màn hình theo bản mẫu.
import { useEffect, useState } from 'react';
import { CLEARANCE_LABEL } from '@taskledger/shared';

function Row({ label, ok, detail }) {
  return (
    <tr>
      <td>{label}</td>
      <td className={ok ? 'ok' : 'bad'}>{ok ? 'OK' : 'LỖI'}</td>
      <td className="muted">{detail}</td>
    </tr>
  );
}

export default function App() {
  const [health, setHealth] = useState(null);
  const [err, setErr] = useState('');
  const [wallet, setWallet] = useState({ has: typeof window.ethereum !== 'undefined', chainId: null });

  const load = () => {
    setErr('');
    fetch('/api/v1/health')
      .then(r => r.json())
      .then(setHealth)
      .catch(() => setErr('Không gọi được server. Server đã chạy chưa (npm run dev)?'));
    if (window.ethereum) window.ethereum.request({ method: 'eth_chainId' }).then(id => setWallet({ has: true, chainId: parseInt(id, 16) }));
  };
  useEffect(load, []);

  return (
    <main>
      <h1>
        Task<span>Ledger</span>
      </h1>
      <p className="muted">Trang kiểm tra cài đặt. Đủ 5 dòng OK là môi trường đã sẵn sàng để bắt đầu các gói việc.</p>
      {err && <p className="bad">{err}</p>}
      <table>
        <tbody>
          <Row label="Server" ok={!!health} detail="https://localhost:8443" />
          <Row label="MySQL" ok={health?.db} detail="npm run db:up, rồi npm run db:password nếu lỗi" />
          <Row label="Blockchain" ok={health?.chain?.node} detail={health?.chain?.node ? 'block ' + health.chain.block : 'npm run chain'} />
          <Row label="Contract" ok={health?.chain?.contract} detail={health?.chain?.address || 'npm run deploy'} />
          <Row
            label="MetaMask"
            ok={wallet.has && wallet.chainId === 31337}
            detail={!wallet.has ? 'Chưa cài tiện ích MetaMask' : wallet.chainId === 31337 ? 'Mạng Hardhat 31337' : 'Chuyển MetaMask sang mạng Hardhat (chain ID 31337), xem README mục 4'}
          />
        </tbody>
      </table>
      <p>
        <button onClick={load}>Kiểm tra lại</button>
      </p>
      <p className="muted">
        Bản mẫu giao diện cần làm theo: <a href="/prototype.html">/prototype.html</a>. Cấp mật dùng chung: {Object.values(CLEARANCE_LABEL).join(', ')}.
      </p>
    </main>
  );
}
