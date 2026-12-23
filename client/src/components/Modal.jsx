// Hộp thoại dùng chung (M07-R01, R12). Giao diện 2.0 theo bản mẫu sc_09: đầu hộp có icon màu + tiêu đề
// + nút đóng, thân hộp, chân hộp nền xám chứa các nút (ModalActions).
//
// Ngoài giao diện, thêm ba việc cho người dùng bàn phím và trình đọc màn hình:
//   - role="dialog" aria-modal: trình đọc màn hình biết đang ở trong hộp thoại;
//   - mở ra thì focus vào ô đầu tiên, đóng lại thì trả focus về nút đã mở nó (không bị lạc focus);
//   - Esc để đóng, Tab không thoát ra ngoài hộp thoại.
import { useEffect, useRef } from 'react';
import { Icon } from './Icon.jsx';

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select, textarea, [tabindex="0"]';

/** Màu ô icon ở đầu hộp, như bản mẫu: nộp bài xanh dương, làm lại vàng, hoàn thành xanh lá, nguy hiểm đỏ. */
const ICON_TONE = {
  sky: 'bg-sky-surface text-sky',
  amber: 'bg-amber-surface text-amber-dark',
  emerald: 'bg-emerald-surface text-emerald-dark',
  crimson: 'bg-crimson-surface text-crimson',
  primary: 'bg-surface-subtle text-primary',
};

export function Modal({
  title,
  onClose,
  children,
  wide = false,
  className = '',
  hideTitle = false,
  icon,
  iconTone = 'primary',
}) {
  const dialogRef = useRef(null);
  // Giữ onClose mới nhất trong ref: effect chỉ chạy một lần lúc mở, không gắn lại listener mỗi lần render.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const previouslyFocused = document.activeElement;
    const dialogElement = dialogRef.current;
    // Bỏ qua nút đóng (X) khi tìm ô focus đầu tiên: mở hộp ra mà focus vào nút đóng thì Enter là đóng mất.
    const autoFocusTarget =
      dialogElement.querySelector('[autofocus]') ??
      dialogElement.querySelector(`.modal-body :is(${FOCUSABLE_SELECTOR})`) ??
      dialogElement.querySelector(FOCUSABLE_SELECTOR);
    autoFocusTarget?.focus();

    const handleKeyDown = event => {
      if (event.key === 'Escape' && onCloseRef.current) onCloseRef.current();
      if (event.key !== 'Tab') return;
      // Giữ Tab trong hộp thoại: tới phần tử cuối thì quay về phần tử đầu và ngược lại.
      const focusableElements = [...dialogElement.querySelectorAll(FOCUSABLE_SELECTOR)];
      if (focusableElements.length === 0) return;
      const firstElement = focusableElements[0];
      const lastElement = focusableElements[focusableElements.length - 1];
      if (event.shiftKey && document.activeElement === firstElement) {
        event.preventDefault();
        lastElement.focus();
      } else if (!event.shiftKey && document.activeElement === lastElement) {
        event.preventDefault();
        firstElement.focus();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      previouslyFocused?.focus?.();
    };
  }, []);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-primary-hover/50 p-lg"
      onMouseDown={event => event.target === event.currentTarget && onClose && onClose()}
    >
      <div
        ref={dialogRef}
        className={`my-auto flex max-h-[calc(100vh-32px)] w-full flex-col overflow-hidden rounded-lg border border-outline bg-surface shadow-[0_16px_40px_-8px_rgba(15,23,42,0.14)] ${
          wide ? 'max-w-3xl' : 'max-w-xl'
        } ${className}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        {/* hideTitle: hộp tự vẽ tiêu đề trong thân (ConfirmTxModal); aria-label vẫn đọc được tiêu đề. */}
        {title && !hideTitle && (
          <header className="flex shrink-0 items-center justify-between gap-md border-b border-outline px-xl py-lg">
            <div className="flex items-center gap-sm">
              {icon && (
                <span
                  className={`inline-flex h-9 w-9 items-center justify-center rounded-sm ${ICON_TONE[iconTone]}`}
                >
                  <Icon name={icon} className="text-headline-md" />
                </span>
              )}
              <h2 className="font-headline text-headline-md text-on-surface">{title}</h2>
            </div>
            {onClose && (
              <button
                type="button"
                aria-label="Đóng"
                onClick={onClose}
                className="rounded p-xs text-on-surface-secondary hover:bg-surface-subtle"
              >
                <Icon name="close" className="text-headline-md" />
              </button>
            )}
          </header>
        )}
        <div className="modal-body flex flex-col gap-lg overflow-y-auto p-xl">{children}</div>
      </div>
    </div>
  );
}

/**
 * Chân hộp thoại chứa các nút. Đặt ở CUỐI children: lề âm kéo nó ra sát mép hộp, nền xám như bản mẫu.
 */
export function ModalActions({ children }) {
  return (
    <div className="-mx-xl -mb-xl mt-sm flex flex-wrap items-center justify-end gap-sm border-t border-outline bg-surface-canvas px-xl py-md">
      {children}
    </div>
  );
}
