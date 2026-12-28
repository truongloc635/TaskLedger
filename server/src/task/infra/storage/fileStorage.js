// Cất file đính kèm ĐÃ MÃ HÓA xuống đĩa (task/infra; cài đặt port FileStorage, M05-R10).
//
//   1. Lưu NGOÀI thư mục web (config.uploadDir, mặc định server/uploads): không route nào phục vụ thẳng
//      thư mục này, muốn lấy file phải qua API có kiểm quyền.
//   2. Tên file trên đĩa là 32 byte NGẪU NHIÊN dạng hex, không dùng tên người dùng gửi lên (chống path
//      traversal kiểu "../../src/app.js", chống đoán tên để dò file người khác).
import { randomBytes } from 'node:crypto';
import { mkdir, writeFile, unlink, readFile } from 'node:fs/promises';
import path from 'node:path';
import { config } from '../../../platform/config.js';

/** Tên file hợp lệ: đúng 64 ký tự hex do chính hàm save sinh ra. */
export const isValidStorageKey = storageKey => /^[0-9a-f]{64}$/.test(storageKey);

/** Ghi file mới, trả storageKey (tên trên đĩa). */
export async function save(buffer) {
  const storageKey = randomBytes(32).toString('hex');
  await mkdir(config.uploadDir, { recursive: true });
  // Cờ 'wx': chỉ tạo file MỚI, nếu tên đã có (gần như không thể với 32 byte ngẫu nhiên) thì báo lỗi
  // chứ không ghi đè file của người khác. Quyền 0o600: chỉ tài khoản chạy server đọc được.
  await writeFile(path.join(config.uploadDir, storageKey), buffer, { flag: 'wx', mode: 0o600 });
  return storageKey;
}

/** Đọc lại một file bản mã (bản sao IPFS, A GĐ2 bản sao). Tên file sai định dạng thì từ chối luôn. */
export async function read(storageKey) {
  if (!isValidStorageKey(storageKey)) throw new Error('storage_key không hợp lệ');
  return readFile(path.join(config.uploadDir, storageKey));
}

/** Xóa file (dọn khi ghi database lỗi). Không ném lỗi nếu file đã không còn. */
export async function remove(storageKey) {
  if (!isValidStorageKey(storageKey)) return;
  await unlink(path.join(config.uploadDir, storageKey)).catch(() => {});
}

/** Thư mục chứa file: present dùng để gửi file về (res.sendFile với root này). */
export const storageRoot = () => config.uploadDir;
