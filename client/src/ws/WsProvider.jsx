// Một kết nối WebSocket cho cả ứng dụng (M07-R08). Mở khi người dùng đã vào được ứng dụng
// (đăng nhập, thiết lập xong, đã mở khóa), đóng khi đăng xuất. Màn hình dùng:
//   const { wsClient, wsStatus } = useWs();
//   useWsMessages(message => { ... }) để nhận tin.
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api/client.js';
import { useSession, requiredGatePath } from '../session.jsx';
import { createWsClient } from './client.js';

const WsContext = createContext({ wsClient: null, wsStatus: 'stopped' });

export function WsProvider({ children }) {
  const session = useSession();
  const [wsStatus, setWsStatus] = useState('stopped');
  const [wsClient, setWsClient] = useState(null);
  const reloadSessionRef = useRef(session.reloadSession);
  reloadSessionRef.current = session.reloadSession;

  const isReady = session.status === 'authenticated' && requiredGatePath(session) === null;
  const userId = session.user?.id;

  useEffect(() => {
    if (!isReady) return undefined;
    const client = createWsClient({
      fetchTicket: async () => (await api.get('/ws-ticket')).data.ticket,
      onStatusChange: setWsStatus,
      // 4001: phiên đã kết thúc ở server. Hỏi lại /auth/me: thất bại thì lớp phiên xóa khóa và
      // chốt chặn đưa về trang đăng nhập.
      onSessionEnded: () => reloadSessionRef.current(),
    });
    client.start();
    setWsClient(client);
    return () => {
      client.stop();
      setWsClient(null);
    };
  }, [isReady, userId]);

  const contextValue = useMemo(() => ({ wsClient, wsStatus }), [wsClient, wsStatus]);
  return <WsContext.Provider value={contextValue}>{children}</WsContext.Provider>;
}

export const useWs = () => useContext(WsContext);

/** Nhận tin từ server trong một màn hình; tự hủy đăng ký khi rời màn hình. */
export function useWsMessages(handleMessage) {
  const { wsClient } = useWs();
  const handlerRef = useRef(handleMessage);
  handlerRef.current = handleMessage;
  useEffect(() => {
    if (!wsClient) return undefined;
    return wsClient.subscribe(message => handlerRef.current(message));
  }, [wsClient]);
}
