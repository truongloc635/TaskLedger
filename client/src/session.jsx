// Trạng thái đăng nhập của cả ứng dụng (M07-R03).
//
// Ứng dụng luôn ở một trong các trạng thái sau, và mỗi trạng thái chỉ được vào một số màn hình:
//   loading        đang hỏi server (GET /auth/me) lúc mở trang
//   anonymous      chưa đăng nhập                         → chỉ SC01, SC02
//   authenticated  đã đăng nhập; còn phải xem setup và khóa:
//       setup.done = false hoặc chưa có cặp khóa          → SC03
//       chưa mở khóa bí mật trong tab này                  → SC04 (trừ Quản trị viên: không có khóa)
//       còn lại                                            → vào ứng dụng
// Cookie phiên là HttpOnly nên JavaScript không đọc được: muốn biết đã đăng nhập chưa thì phải hỏi server.
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api, apiHandlers } from './api/client.js';
import { keyStore } from './crypto/index.js';

const SessionContext = createContext(null);

const ANONYMOUS_SESSION = { status: 'anonymous', user: null, setup: null };

export function SessionProvider({ children }) {
  const [session, setSession] = useState({ status: 'loading', user: null, setup: null });
  // keyStore là biến thường, React không biết khi nó đổi; giữ thêm một cờ trong state để vẽ lại.
  const [isKeyUnlocked, setIsKeyUnlocked] = useState(keyStore.hasPrivateKey());

  const forgetEverything = useCallback(() => {
    keyStore.clear(); // đăng xuất hay hết phiên đều xóa khóa khỏi bộ nhớ (M06-R10)
    setIsKeyUnlocked(false);
    setSession(ANONYMOUS_SESSION);
  }, []);

  /** Hỏi lại server thông tin người dùng (sau đăng nhập, sau mỗi bước thiết lập, sau liên kết ví). */
  const reloadSession = useCallback(async () => {
    try {
      const { data } = await api.get('/auth/me');
      setSession({ status: 'authenticated', user: data.user, setup: data.setup });
      return data;
    } catch {
      forgetEverything();
      return null;
    }
  }, [forgetEverything]);

  useEffect(() => {
    apiHandlers.onSessionExpired = forgetEverything;
    reloadSession();
  }, [reloadSession, forgetEverything]);

  const logout = useCallback(async () => {
    try {
      await api.post('/auth/logout');
    } catch {
      // Đăng xuất phía server lỗi (mạng) thì vẫn xóa khóa và trạng thái phía trình duyệt.
    }
    forgetEverything();
  }, [forgetEverything]);

  const markKeyUnlocked = useCallback(() => setIsKeyUnlocked(keyStore.hasPrivateKey()), []);

  const contextValue = useMemo(
    () => ({ ...session, isKeyUnlocked, reloadSession, logout, markKeyUnlocked }),
    [session, isKeyUnlocked, reloadSession, logout, markKeyUnlocked],
  );
  return <SessionContext.Provider value={contextValue}>{children}</SessionContext.Provider>;
}

export const useSession = () => useContext(SessionContext);

/** Quản trị viên không có khóa mã hóa (không đọc nội dung nhiệm vụ), nên không qua SC03 bước 3 và SC04. */
export const needsEncryptionKeys = user => user?.role === 'LEADER' || user?.role === 'STAFF';

/** Thiết lập đã xong hết chưa: đổi mật khẩu tạm, bật 2FA (server), và có cặp khóa (nếu cần khóa). */
export const isSetupComplete = (user, setup) =>
  Boolean(setup?.done) && (!needsEncryptionKeys(user) || Boolean(user?.hasKeys));

/** Trang đầu tiên sau khi vào ứng dụng, theo vai trò. */
export const homePathFor = user => (user?.role === 'ADMIN' ? '/quan-tri/tai-khoan' : '/nhiem-vu');

/**
 * Màn hình người dùng PHẢI tới lúc này, hoặc null nếu đã được vào ứng dụng (M07-R03).
 * Tách thành hàm thuần để test được mà không cần React.
 */
export function requiredGatePath({ status, user, setup, isKeyUnlocked }) {
  if (status !== 'authenticated') return '/dang-nhap';
  if (!isSetupComplete(user, setup)) return '/thiet-lap';
  if (needsEncryptionKeys(user) && !isKeyUnlocked) return '/mo-khoa';
  return null;
}
