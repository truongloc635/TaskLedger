// Trạng thái server cho cả ứng dụng: chế độ an toàn hay dễ bị tấn công (huy hiệu trên thanh trên,
// mục 5), chế độ demo, địa chỉ contract. Đọc GET /health lúc mở trang và mỗi 30 giây.
//
// securityMode (SECURE | VULNERABLE) là việc của M09. Chưa có M09 thì /health không có trường này,
// giao diện coi như SECURE: server hiện tại chỉ chạy được chế độ an toàn.
import { createContext, useContext, useEffect, useState } from 'react';
import { api } from './api/client.js';

const HEALTH_POLL_INTERVAL_MS = 30_000;

const ServerStatusContext = createContext({ securityMode: 'SECURE', demoMode: false, health: null });

export function ServerStatusProvider({ children }) {
  const [serverStatus, setServerStatus] = useState({ securityMode: 'SECURE', demoMode: false, health: null });

  useEffect(() => {
    let isActive = true;
    const loadHealth = async () => {
      try {
        const { data } = await api.get('/health');
        if (!isActive) return;
        setServerStatus({
          securityMode: data.securityMode === 'VULNERABLE' ? 'VULNERABLE' : 'SECURE',
          demoMode: Boolean(data.demoMode),
          health: data,
        });
      } catch {
        // Server tắt: giữ trạng thái cũ; các màn hình tự báo lỗi khi gọi API của mình.
      }
    };
    loadHealth();
    const timer = setInterval(loadHealth, HEALTH_POLL_INTERVAL_MS);
    return () => {
      isActive = false;
      clearInterval(timer);
    };
  }, []);

  return <ServerStatusContext.Provider value={serverStatus}>{children}</ServerStatusContext.Provider>;
}

export const useServerStatus = () => useContext(ServerStatusContext);
