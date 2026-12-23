// Trang kiểm tra cài đặt (gói M01, giao diện 2.0 theo bản mẫu sc_00), giữ lại ở đường dẫn /kiem-tra để kiểm môi trường khi cài máy mới.
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Icon } from '../components/Icon.jsx';
import { CLEARANCE_LABEL, sha256Hex, canonicalJson } from '@taskledger/shared';

// Vector chuẩn: SHA-256("abc"). Trình duyệt phải ra đúng giá trị này, giống Node (M01-R05).
const ABC_SHA256 = '0xba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
// Hash của canonicalJson một object tiếng Việt, tính sẵn bằng Node (shared/test/hash.test.js).
const SAMPLE = { title: 'Nhiệm vụ Tuyệt mật', b: [2, 1], a: null };
const SAMPLE_SHA256 = '0xc1b000305ae607ab3c5df357438d27a8f7aad65448c6df26204b4ed3404be8d7';

/** Một dòng kết quả. ok: true (đạt), false (lỗi), null (đang kiểm). */
function CheckRow({ label, ok, detail, isCode = false }) {
  const tone =
    ok === null
      ? {
          icon: 'progress_activity',
          circle: 'bg-surface-subtle text-on-surface-secondary',
          badge: 'border-outline bg-surface-subtle text-on-surface-secondary',
          text: '…',
        }
      : ok
        ? {
            icon: 'check_circle',
            circle: 'bg-emerald-surface text-emerald-dark',
            badge: 'border-emerald-border bg-emerald-surface text-emerald-dark',
            text: 'OK',
          }
        : {
            icon: 'error',
            circle: 'bg-crimson-surface text-crimson',
            badge: 'border-crimson-border bg-crimson-surface text-crimson-dark',
            text: 'LỖI',
          };
  return (
    <div className="flex items-center justify-between gap-md rounded-md border border-outline bg-surface-canvas p-lg">
      <div className="flex items-center gap-md">
        <span
          className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${tone.circle}`}
        >
          <Icon name={tone.icon} className="text-headline-md" />
        </span>
        <div className="flex flex-col gap-xs">
          <h2 className="font-title text-title-sm text-on-surface">{label}</h2>
          {isCode ? (
            <code className="font-mono text-mono-sm text-on-surface-secondary">{detail}</code>
          ) : (
            <span className="font-body text-body-sm text-on-surface-secondary">{detail}</span>
          )}
        </div>
      </div>
      <span
        className={`inline-flex items-center rounded-full border px-md py-xs font-label text-label-sm ${tone.badge}`}
      >
        {tone.text}
      </span>
    </div>
  );
}

export function InstallCheck() {
  const [health, setHealth] = useState(null);
  const [err, setErr] = useState('');
  const [hashOk, setHashOk] = useState(null);
  const [isChecking, setIsChecking] = useState(true);

  useEffect(() => {
    Promise.all([sha256Hex('abc'), sha256Hex(canonicalJson(SAMPLE))])
      .then(([a, b]) => setHashOk(a === ABC_SHA256 && b === SAMPLE_SHA256))
      .catch(() => setHashOk(false));
  }, []);

  const load = () => {
    setErr('');
    setIsChecking(true);
    fetch('/api/v1/health')
      .then(r => r.json())
      .then(setHealth)
      .catch(() => {
        setHealth(null);
        setErr('Không gọi được server. Server đã chạy chưa (npm run dev)?');
      })
      .finally(() => setIsChecking(false));
  };
  useEffect(load, []);

  const serverOk = isChecking ? null : !!health;
  const dbOk = isChecking ? null : !!health?.db;
  const passedCount = [serverOk, dbOk, hashOk].filter(Boolean).length;
  const isAllOk = passedCount === 3;

  return (
    <div className="flex min-h-screen items-center justify-center p-xl">
      <main className="flex w-full max-w-2xl flex-col gap-xl rounded-lg border border-outline bg-surface p-2xl shadow-md">
        <header className="flex flex-wrap items-center justify-between gap-md border-b border-outline pb-lg">
          <div className="flex items-center gap-md">
            <span className="inline-flex h-10 w-10 items-center justify-center rounded-md bg-primary text-on-primary">
              <Icon name="shield_lock" className="text-headline-md text-emerald" />
            </span>
            <div className="flex flex-col">
              <h1 className="font-headline text-headline-md text-on-surface">TaskLedger</h1>
              <span className="font-body text-body-sm text-on-surface-secondary">
                Kiểm tra cài đặt môi trường (/kiem-tra)
              </span>
            </div>
          </div>
          <span
            className={`inline-flex items-center gap-xs rounded-full border px-md py-xs font-label text-label-md ${
              isAllOk
                ? 'border-emerald-border bg-emerald-surface text-emerald-dark'
                : 'border-amber-border bg-amber-surface text-amber-dark'
            }`}
          >
            <span
              className={`h-2 w-2 rounded-full ${isAllOk ? 'bg-emerald' : 'bg-amber'}`}
              aria-hidden="true"
            />
            {isAllOk ? 'Hệ thống sẵn sàng' : 'Chưa sẵn sàng'} ({passedCount}/3 OK)
          </span>
        </header>

        <p className="font-body text-body-md text-on-surface-secondary">
          Trang kiểm tra cài đặt. Đủ 3 dòng OK là môi trường đã sẵn sàng để bắt đầu các gói việc.
        </p>
        {err && (
          <p
            role="alert"
            className="rounded-sm border border-crimson-border bg-crimson-surface p-md font-body text-body-sm text-crimson-dark"
          >
            {err}
          </p>
        )}

        <section className="flex flex-col gap-md" aria-label="Kết quả kiểm tra hệ thống">
          {/* window.location.origin: ở máy là https://localhost:8443, trên VPS là tên miền thật. */}
          <CheckRow label="Server API (HTTPS)" ok={serverOk} detail={window.location.origin} isCode />
          <CheckRow
            label="Cơ sở dữ liệu MySQL 8"
            ok={dbOk}
            detail={dbOk === false ? 'npm run db:up, rồi npm run db:password nếu lỗi' : 'Kết nối ổn định'}
          />
          <CheckRow
            label="Mã hóa trình duyệt (Web Crypto)"
            ok={hashOk}
            detail="SHA-256 và canonicalJson khớp với Node"
          />
        </section>

        <p className="font-body text-body-sm text-on-surface-secondary">
          Cấp mật dùng chung: {Object.values(CLEARANCE_LABEL).join(', ')}.
        </p>

        <footer className="flex flex-wrap items-center justify-between gap-md border-t border-outline pt-lg">
          <button type="button" className="btn-secondary" onClick={load} disabled={isChecking}>
            <Icon name="refresh" className="text-headline-md" />
            Kiểm tra lại
          </button>
          <Link to="/dang-nhap" className="btn-primary">
            Đi tới Đăng nhập
            <Icon name="arrow_forward" className="text-headline-md" />
          </Link>
        </footer>
      </main>
    </div>
  );
}
