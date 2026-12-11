// Thông báo nhỏ góc dưới màn hình (M07-R01). Màn hình nào cũng gọi được: const toast = useToast();
// toast('Đã giao nhiệm vụ.') hoặc toast('Lỗi...', 'bad'). Tự biến mất sau 4,2 giây như bản mẫu.
import { createContext, useCallback, useContext, useState } from 'react';

const ToastContext = createContext(() => {});
const TOAST_LIFETIME_MS = 4200;

export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);

  const showToast = useCallback((message, kind = 'info') => {
    const toastId = crypto.randomUUID();
    setToasts(current => [...current, { id: toastId, message, kind }]);
    setTimeout(() => setToasts(current => current.filter(toast => toast.id !== toastId)), TOAST_LIFETIME_MS);
  }, []);

  return (
    <ToastContext.Provider value={showToast}>
      {children}
      {/* aria-live: trình đọc màn hình đọc thông báo mới mà không cần chuyển focus. */}
      <div className="toasts" aria-live="polite">
        {toasts.map(toast => (
          <div key={toast.id} className={'toast' + (toast.kind === 'bad' ? ' bad' : '')}>
            {toast.message}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export const useToast = () => useContext(ToastContext);
