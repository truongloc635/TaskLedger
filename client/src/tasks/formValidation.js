// Kiểm form giao nhiệm vụ (SC07) và form nộp kết quả (SC09) trên trình duyệt (M07-R07).
//
// Vì sao kiểm ở trình duyệt dù server kiểm lại: dữ liệu bị mã hóa TRƯỚC khi gửi, nên server chỉ đo
// được kích thước bản mã chứ không đếm được "tiêu đề 5 đến 150 ký tự". Quy tắc về nội dung chỉ kiểm
// được ở đây; quy tắc về quyền (cấp mật, thành viên, ví) server vẫn kiểm lại đầy đủ.
// Tách thành hàm thuần (không React) để test riêng được.
import { validateFiles } from '../components/FilePick.jsx';

export const TITLE_MIN = 5;
export const TITLE_MAX = 150;
export const DESCRIPTION_MIN = 10;
export const DESCRIPTION_MAX = 5000;
export const MEMBERS_MIN = 1;
export const MEMBERS_MAX = 10;
export const MIN_DEADLINE_AHEAD_MS = 60 * 60 * 1000;
export const SUBMISSION_MIN = 10;
export const SUBMISSION_MAX = 10000;
export const SUBMISSION_NOTE_MAX = 300;

/** Đếm ký tự theo code point (emoji, chữ tổ hợp đếm đúng), sau khi bỏ khoảng trắng hai đầu. */
export const countCharacters = text => [...text.trim()].length;

/**
 * @param {{ title: string, description: string, classification: number, memberIds: string[],
 *           submitterId: string, deadlineLocal: string, files: File[] }} values
 * @param {{ leaderClearance: number, nowMs?: number }} context
 * @returns {Record<string, string>} lỗi theo tên trường; rỗng là hợp lệ
 */
export function validateAssignForm(values, { leaderClearance, nowMs = Date.now() }) {
  const errors = {};
  const titleLength = countCharacters(values.title);
  if (titleLength < TITLE_MIN || titleLength > TITLE_MAX) {
    errors.title = `Tiêu đề cần ${TITLE_MIN} đến ${TITLE_MAX} ký tự.`;
  }
  const descriptionLength = countCharacters(values.description);
  if (descriptionLength < DESCRIPTION_MIN || descriptionLength > DESCRIPTION_MAX) {
    errors.description = `Mô tả cần ${DESCRIPTION_MIN} đến ${DESCRIPTION_MAX} ký tự.`;
  }
  if (![1, 2, 3].includes(values.classification) || values.classification > leaderClearance) {
    errors.classification = 'Cấp mật không được cao hơn cấp của bạn.';
  }
  if (values.memberIds.length < MEMBERS_MIN || values.memberIds.length > MEMBERS_MAX) {
    errors.members = `Chọn từ ${MEMBERS_MIN} đến ${MEMBERS_MAX} nhân viên.`;
  }
  if (!values.submitterId || !values.memberIds.includes(values.submitterId)) {
    errors.submitter = 'Chọn người nộp trong số thành viên.';
  }
  const deadlineMs = new Date(values.deadlineLocal).getTime();
  if (!deadlineMs || deadlineMs < nowMs + MIN_DEADLINE_AHEAD_MS) {
    errors.deadline = 'Hạn chót phải sau thời điểm hiện tại ít nhất 1 giờ.';
  }
  const filesError = validateFiles(values.files);
  if (filesError) errors.files = filesError;
  return errors;
}

/** datetime-local ("2026-12-20T09:30", giờ máy người dùng) ra giây Unix cho server và contract. */
export const localInputToSeconds = deadlineLocal => Math.floor(new Date(deadlineLocal).getTime() / 1000);

/** Giá trị cho ô datetime-local từ một mốc mili giây (theo giờ máy). */
export function toLocalInputValue(timeMs) {
  const date = new Date(timeMs);
  const pad = number => String(number).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * @param {{ content: string, note: string, files: File[] }} values
 * @returns {Record<string, string>}
 */
export function validateSubmitForm(values) {
  const errors = {};
  const contentLength = countCharacters(values.content);
  if (contentLength < SUBMISSION_MIN || contentLength > SUBMISSION_MAX) {
    errors.content = `Nội dung cần ${SUBMISSION_MIN} đến ${SUBMISSION_MAX} ký tự.`;
  }
  if (countCharacters(values.note) > SUBMISSION_NOTE_MAX) {
    errors.note = `Ghi chú tối đa ${SUBMISSION_NOTE_MAX} ký tự.`;
  }
  const filesError = validateFiles(values.files);
  if (filesError) errors.files = filesError;
  return errors;
}
