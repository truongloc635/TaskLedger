// Quét mẫu XSS sau khi giải mã (M06-R09, mục 11.2).
//
// Vì sao quét ở trình duyệt: chat mã hóa đầu-cuối nên server chỉ thấy bản mã, không tự quét được nội
// dung (đánh đổi phải nêu trong báo cáo). Người nhận giải mã xong mới thấy chữ; thấy mẫu nguy hiểm thì
// gửi security.report (kind XSS_PATTERN, taskId) để Quản trị viên biết có người đang thử tấn công.
//
// Quét KHÔNG phải là lớp chặn chính. Lớp chặn chính là React luôn hiện tin nhắn bằng text node (không
// bao giờ dangerouslySetInnerHTML) và CSP chặn script nội tuyến. Quét chỉ để PHÁT HIỆN và báo cáo, nên
// được phép bắt hơi rộng; lỡ bắt nhầm thì chỉ thêm một dòng cảnh báo, không mất tin nhắn nào.

/** Ba nhóm mẫu theo mục 11.2. Tên mẫu (không phải nội dung) là thứ duy nhất được báo đi. */
const XSS_PATTERNS = [
  // <script>, </script>, < script ...>
  { name: 'SCRIPT_TAG', regex: /<\s*\/?\s*script\b/i },
  // Thuộc tính on*= BÊN TRONG một thẻ: <img src=x onerror=...>, <svg/onload=...>. Bắt buộc có "<" phía
  // trước để câu thường như "online = tốt" không bị coi là tấn công.
  { name: 'EVENT_HANDLER', regex: /<[^>]*[\s"'/]on[a-z]+\s*=/i },
  // javascript: kể cả khi chèn khoảng trắng, tab, xuống dòng giữa các chữ (java\tscript:) để lách.
  { name: 'JAVASCRIPT_URL', regex: /j\s*a\s*v\s*a\s*s\s*c\s*r\s*i\s*p\s*t\s*:/i },
];

/**
 * @param {string} text văn bản đã giải mã
 * @returns {{ isSuspicious: boolean, matchedPatterns: string[] }}
 */
export function scanXss(text) {
  // NFKC đổi ký tự "toàn chiều rộng" về ký tự thường: "＜script＞" thành "<script>". Không chuẩn hóa thì
  // kẻ tấn công chỉ cần gõ ký tự trông giống là lọt khỏi mẫu.
  const normalizedText = String(text).normalize('NFKC');
  const matchedPatterns = XSS_PATTERNS.filter(pattern => pattern.regex.test(normalizedText)).map(
    pattern => pattern.name,
  );
  return { isSuspicious: matchedPatterns.length > 0, matchedPatterns };
}
