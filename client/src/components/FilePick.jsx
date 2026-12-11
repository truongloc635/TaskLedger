// Chọn file đính kèm cho form giao và form nộp (M07-R01, R07, mục 5.2, 5.3).
// Giữ File thật (không chỉ tên như bản mẫu) để còn mã hóa và tải lên.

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

export function FilePick({ id = 'file-pick', files, onChange, errorMessage }) {
  return (
    <>
      <input
        id={id}
        type="file"
        multiple
        accept={ALLOWED_FILE_EXTENSIONS.map(extension => '.' + extension).join(',')}
        aria-describedby={id + '-hint'}
        onChange={event => onChange(Array.from(event.target.files))}
      />
      <div className="small muted" id={id + '-hint'} style={{ marginTop: 4 }}>
        Tối đa {MAX_FILES} file, 10 MB mỗi file: {ALLOWED_FILE_EXTENSIONS.join(', ')}. File được mã hóa trên
        trình duyệt trước khi tải lên.
      </div>
      {files.length > 0 && (
        <div className="small" style={{ marginTop: 4 }}>
          {files.map(file => `${file.name} (${(file.size / 1048576).toFixed(1)} MB)`).join(' · ')}
        </div>
      )}
      {errorMessage && (
        <div className="err" role="alert">
          {errorMessage}
        </div>
      )}
    </>
  );
}
