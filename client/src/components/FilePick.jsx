// Chọn file đính kèm cho form giao và form nộp (M07-R01, R07, mục 5.2, 5.3).
// Giữ File thật (không chỉ tên như bản mẫu) để còn mã hóa và tải lên.
import { Icon } from './Icon.jsx';

export const MAX_FILES = 5;
export const MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024;
export const ALLOWED_FILE_EXTENSIONS = ['pdf', 'docx', 'xlsx', 'png', 'jpg', 'zip'];

const extensionOf = fileName => fileName.split('.').pop().toLowerCase();

/** Kiểm danh sách file theo mục 5.2. Trả câu lỗi tiếng Việt, hoặc chuỗi rỗng nếu hợp lệ. */
export function validateFiles(files) {
  if (files.length > MAX_FILES) return `Tối đa ${MAX_FILES} file.`;
  const oversizedFile = files.find(file => file.size > MAX_FILE_SIZE_BYTES);
  if (oversizedFile) return `${oversizedFile.name} vượt 10 MB.`;
  const disallowedFile = files.find(file => !ALLOWED_FILE_EXTENSIONS.includes(extensionOf(file.name)));
  if (disallowedFile) return `${disallowedFile.name}: định dạng không được phép.`;
  return '';
}

/**
 * Ô chọn file kiểu "kéo thả" của bản mẫu: cả khung viền đứt là một <label> bọc <input type="file"> ẩn,
 * nên bấm vào đâu trong khung cũng mở hộp chọn file, và kéo file thả vào khung cũng được (trình duyệt
 * tự xử lý vì input nằm trong label). Input chỉ ẩn bằng sr-only, không display:none, để vẫn Tab tới được.
 */
export function FilePick({ id = 'file-pick', files, onChange, errorMessage }) {
  return (
    <div className="flex flex-col gap-xs">
      <label
        htmlFor={id}
        className="flex cursor-pointer items-center justify-center gap-sm rounded-md border-2 border-dashed border-outline-strong bg-surface-canvas p-md text-on-surface-secondary transition-colors hover:border-primary focus-within:border-primary"
      >
        <Icon name="attach_file" className="text-headline-md text-primary" />
        <span className="font-body text-body-sm">Kéo thả tệp hoặc bấm để chọn từ thiết bị</span>
        <input
          id={id}
          className="sr-only"
          type="file"
          multiple
          accept={ALLOWED_FILE_EXTENSIONS.map(extension => '.' + extension).join(',')}
          aria-describedby={id + '-hint'}
          onChange={event => onChange(Array.from(event.target.files))}
        />
      </label>
      <p className="field-hint" id={id + '-hint'}>
        Tối đa {MAX_FILES} file, 10 MB mỗi file: {ALLOWED_FILE_EXTENSIONS.join(', ')}. File được mã hóa trên
        trình duyệt trước khi tải lên.
      </p>
      {files.length > 0 && (
        <ul className="flex flex-col gap-xs">
          {files.map(file => (
            <li
              key={file.name + file.size}
              className="flex items-center gap-sm rounded-sm border border-outline bg-surface px-md py-xs font-body text-body-sm text-on-surface"
            >
              <Icon name="description" className="text-body-md text-on-surface-secondary" />
              <span className="truncate">{file.name}</span>
              <span className="ml-auto shrink-0 font-mono text-mono-sm text-on-surface-secondary">
                {(file.size / 1048576).toFixed(1)} MB
              </span>
            </li>
          ))}
        </ul>
      )}
      {errorMessage && (
        <p className="field-error" role="alert">
          {errorMessage}
        </p>
      )}
    </div>
  );
}
