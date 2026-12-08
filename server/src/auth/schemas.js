// Schema zod cho body của nhóm /auth (mục 10.4: mọi body kiểm tra bằng schema strict).
// .strict(): có trường lạ là từ chối, không âm thầm bỏ qua.
import { z } from 'zod';

// Khi đăng nhập không kiểm định dạng username (4-32 ký tự [a-z0-9_.]): báo "sai định dạng" sẽ
// cho kẻ tấn công biết thêm thông tin. Chỉ chặn kiểu dữ liệu và độ dài quá mức.
export const loginSchema = z
  .object({
    username: z.string().min(1).max(64),
    password: z.string().min(1).max(256), // giới hạn để argon2 không phải băm chuỗi khổng lồ
  })
  .strict();

// Mã TOTP: đúng 6 chữ số
export const totpCodeSchema = z.object({ code: z.string().regex(/^\d{6}$/) }).strict();
