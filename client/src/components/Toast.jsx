// Thông báo nhỏ góc dưới màn hình (M07-R01). Màn hình nào cũng gọi được: const toast = useToast();
// toast('Đã giao nhiệm vụ.') hoặc toast('Lỗi...', 'bad'). Tự biến mất sau 4,2 giây.
// Giao diện 2.0: thẻ trắng viền trái màu (xanh: thành công/thông tin, đỏ: lỗi).
import { createContext, useCallback, useContext, useState } from 'react';
import { Icon } from './Icon.jsx';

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
      <div className="fixed bottom-lg right-lg z-[60] flex max-w-sm flex-col gap-sm" aria-live="polite">
        {toasts.map(toast => {
          const isBad = toast.kind === 'bad';
          return (
            <div
              key={toast.id}
              className={`flex items-start gap-sm rounded-md border border-outline border-l-4 bg-surface p-md shadow-[0_16px_40px_-8px_rgba(15,23,42,0.18)] ${
                isBad ? 'border-l-crimson' : 'border-l-emerald'
              }`}
            >
              <Icon
                name={isBad ? 'error' : 'check_circle'}
                className={`shrink-0 text-headline-md ${isBad ? 'text-crimson' : 'text-emerald-dark'}`}
              />
              <span className="font-body text-body-sm text-on-surface">{toast.message}</span>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}

export const useToast = () => useContext(ToastContext);
