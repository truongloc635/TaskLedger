// Component DUY NHẤT trong toàn bộ mã giao diện được dùng dangerouslySetInnerHTML (M07-R09).
//
// Chỉ để trình diễn kịch bản XSS ở chế độ VULNERABLE (M09, M10): tin chat được chèn như HTML, nên đoạn
// <img src=x onerror=...> trong tin sẽ chạy. Hai điều kiện phải CÙNG đúng mới chèn HTML:
//   - server báo securityMode = VULNERABLE (Quản trị viên bật trong SC16);
//   - server chạy với DEMO_MODE=true (máy demo, không bao giờ là máy thật).
// Thiếu một trong hai thì component tự lùi về hiển thị văn bản thuần, kể cả khi bị gọi nhầm.
import { useServerStatus } from '../serverStatus.jsx';

export function VulnerableMessage({ text }) {
  const { securityMode, demoMode } = useServerStatus();
  if (securityMode !== 'VULNERABLE' || demoMode !== true) return <>{text}</>;
  return <span dangerouslySetInnerHTML={{ __html: text }} />;
}
