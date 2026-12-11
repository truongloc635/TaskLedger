// Hộp thoại dùng chung (M07-R01, R12).
//
// Ngoài giao diện của bản mẫu, thêm ba việc cho người dùng bàn phím và trình đọc màn hình:
//   - role="dialog" aria-modal: trình đọc màn hình biết đang ở trong hộp thoại;
//   - mở ra thì focus vào ô đầu tiên, đóng lại thì trả focus về nút đã mở nó (không bị lạc focus);
//   - Esc để đóng, Tab không thoát ra ngoài hộp thoại.
import { useEffect, useRef } from 'react';

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select, textarea, [tabindex="0"]';

export function Modal({ title, onClose, children, wide = false, className = '', hideTitle = false }) {
  const dialogRef = useRef(null);
  // Giữ onClose mới nhất trong ref: effect chỉ chạy một lần lúc mở, không gắn lại listener mỗi lần render.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const previouslyFocused = document.activeElement;
    const dialogElement = dialogRef.current;
    const autoFocusTarget =
      dialogElement.querySelector('[autofocus]') ?? dialogElement.querySelector(FOCUSABLE_SELECTOR);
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
      className="overlay"
      onMouseDown={event => event.target === event.currentTarget && onClose && onClose()}
    >
      <div
        ref={dialogRef}
        className={'modal ' + className}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        style={wide ? { maxWidth: 760 } : undefined}
      >
        {/* hideTitle: hộp tự vẽ tiêu đề trong thân (ConfirmTxModal); aria-label vẫn đọc được tiêu đề. */}
        {title && !hideTitle && <h2>{title}</h2>}
        {children}
      </div>
    </div>
  );
}
