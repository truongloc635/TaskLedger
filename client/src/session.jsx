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
// Cookie phiên dùng chung cho MỌI tab của một trình duyệt: mỗi trình duyệt chỉ đăng nhập được MỘT tài
// khoản tại một thời điểm. Tab khác đăng nhập tài khoản khác thì tab này phải chuyển theo (xem phần
// "đồng bộ giữa các tab" bên dưới), nếu không nó vẫn hiện Lãnh đạo mà server lại thấy Nhân viên.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api, apiHandlers } from './api/client.js';
import { keyStore } from './crypto/index.js';

const SessionContext = createContext(null);

const ANONYMOUS_SESSION = { status: 'anonymous', user: null, setup: null };

/** Kênh báo tin giữa các tab cùng origin. Chỉ báo "phiên vừa đổi", không gửi dữ liệu gì của phiên. */
const SESSION_CHANNEL_NAME = 'taskledger-session';

/** Câu báo khi tab bị chuyển sang tài khoản khác. Tách hàm để test được. */
export const accountSwitchedMessage = newUser =>
  `Trình duyệt này vừa đăng nhập tài khoản "${newUser.displayName || newUser.username}" ở tab khác. ` +
  'Mỗi trình duyệt chỉ giữ một phiên đăng nhập, nên tab này đã chuyển sang tài khoản đó.';

export function SessionProvider({ children }) {
  const [session, setSession] = useState({ status: 'loading', user: null, setup: null });
  // keyStore là biến thường, React không biết khi nó đổi; giữ thêm một cờ trong state để vẽ lại.
  const [isKeyUnlocked, setIsKeyUnlocked] = useState(keyStore.hasPrivateKey());
  const [accountNotice, setAccountNotice] = useState(null);

  // Id người mà tab ĐANG HIỂN THỊ. Dùng ref (không phải state) vì lớp API đọc nó ngay lúc gửi request,
  // kể cả giữa hai lần React vẽ lại.
  const shownUserIdRef = useRef(null);
  const sessionChannelRef = useRef(null);
  const userChangeCheckRef = useRef(null);

  const forgetEverything = useCallback(() => {
    keyStore.clear(); // đăng xuất hay hết phiên đều xóa khóa khỏi bộ nhớ (M06-R10)
    shownUserIdRef.current = null;
    setIsKeyUnlocked(false);
    setSession(ANONYMOUS_SESSION);
  }, []);

  const announceToOtherTabs = useCallback(() => {
    sessionChannelRef.current?.postMessage({ type: 'session-changed' });
  }, []);

  /**
   * Hỏi lại server cookie hiện tại là của ai (sau đăng nhập, sau mỗi bước thiết lập, khi tab khác báo).
   * fromOtherTab: lần hỏi này do tab khác báo, thì không báo ngược lại (tránh hai tab báo qua báo lại).
   */
  const reloadSession = useCallback(
    async ({ fromOtherTab = false } = {}) => {
      const previousUserId = shownUserIdRef.current;
      try {
        const { data } = await api.get('/auth/me');
        const isDifferentAccount = data.user.id !== previousUserId;
        if (isDifferentAccount && previousUserId) {
          // Khóa bí mật đang mở trong tab là của người CŨ: phải xóa, nếu không tab sẽ ký và giải mã
          // bằng khóa người này trong khi server ghi nhận thao tác cho người kia.
          keyStore.clear();
          setIsKeyUnlocked(false);
          setAccountNotice(accountSwitchedMessage(data.user));
        }
        shownUserIdRef.current = data.user.id;
        setSession({ status: 'authenticated', user: data.user, setup: data.setup });
        if (isDifferentAccount && !fromOtherTab) announceToOtherTabs();
        return data;
      } catch {
        forgetEverything();
        return null;
      }
    },
    [forgetEverything, announceToOtherTabs],
  );

  useEffect(() => {
    apiHandlers.onSessionExpired = forgetEverything;
    apiHandlers.getExpectedUserId = () => shownUserIdRef.current;
    // Server trả 409 SESSION_USER_CHANGED: cookie đã đổi chủ (tab khác đăng nhập người khác) mà tab này
    // chưa biết. Nhiều request cùng nhận 409 thì cũng chỉ hỏi lại /auth/me một lần.
    apiHandlers.onUserChanged = () => {
      userChangeCheckRef.current ??= reloadSession().finally(() => {
        userChangeCheckRef.current = null;
      });
    };
    reloadSession();
  }, [reloadSession, forgetEverything]);

  // ---------- Đồng bộ giữa các tab ----------
  // Tab khác đăng nhập hay đăng xuất thì cookie của cả trình duyệt đã đổi: hỏi lại server ngay để tab
  // này chuyển theo, không đợi tới lúc người dùng bấm nút rồi mới bị từ chối. Trình duyệt không có
  // BroadcastChannel thì vẫn còn lớp chặn 409 ở server, chỉ là phát hiện muộn hơn.
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return undefined;
    const sessionChannel = new BroadcastChannel(SESSION_CHANNEL_NAME);
    sessionChannel.onmessage = () => reloadSession({ fromOtherTab: true });
    sessionChannelRef.current = sessionChannel;
    return () => {
      sessionChannelRef.current = null;
      sessionChannel.close();
    };
  }, [reloadSession]);

  const logout = useCallback(async () => {
    try {
      await api.post('/auth/logout');
    } catch {
      // Đăng xuất phía server lỗi (mạng) thì vẫn xóa khóa và trạng thái phía trình duyệt.
    }
    forgetEverything();
    announceToOtherTabs(); // phiên đã đóng cho cả trình duyệt: các tab khác cũng về trang đăng nhập
  }, [forgetEverything, announceToOtherTabs]);

  const markKeyUnlocked = useCallback(() => setIsKeyUnlocked(keyStore.hasPrivateKey()), []);
  const clearAccountNotice = useCallback(() => setAccountNotice(null), []);

  const contextValue = useMemo(
    () => ({
      ...session,
      isKeyUnlocked,
      reloadSession,
      logout,
      markKeyUnlocked,
      accountNotice,
      clearAccountNotice,
    }),
    [session, isKeyUnlocked, reloadSession, logout, markKeyUnlocked, accountNotice, clearAccountNotice],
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
