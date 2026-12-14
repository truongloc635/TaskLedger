// Schema zod cho body của nhóm /auth, /me, /admin (identity/present) (mục 10.4: mọi body kiểm tra bằng schema strict).
// .strict(): có trường lạ là từ chối, không âm thầm bỏ qua.
import { z } from 'zod';
import { PASSWORD_MAX } from '@taskledger/shared';
import { publicKeySchema } from '../../../platform/jwkSchema.js';
import { ACCESS_EVENTS } from '../../infra/mysql/accessLogRepository.js';
import { roleClearanceProblem } from '../../domain/user.js';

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

// Đổi mật khẩu (M02-R08). code bắt buộc khi đã bật 2FA (route kiểm), chưa bật thì bỏ trống:
// bước thiết lập lần đầu (SC03) đổi mật khẩu tạm TRƯỚC khi quét QR.
// Chính sách mật khẩu mới kiểm ở route bằng passwordProblems để trả từng lỗi cụ thể.
export const changePasswordSchema = z
  .object({
    oldPassword: z.string().min(1).max(256),
    newPassword: z
      .string()
      .min(1)
      .max(PASSWORD_MAX * 4), // độ dài thật (theo ký tự) kiểm ở chính sách
    code: z
      .string()
      .regex(/^\d{6}$/)
      .optional(),
  })
  .strict();

// ---------- Khóa mã hóa của người dùng (M02-R10, mục 9 tài liệu thiết kế) ----------

// Khóa công khai P-256 dạng JWK: schema dùng chung ở platform/jwkSchema.js (phần nhiệm vụ cũng dùng).

// A GĐ6: thêm signingPublicKey, khóa ký CÔNG KHAI ECDSA P-256. Cùng dạng JWK với khóa ECDH (kty EC,
// crv P-256, x, y), nên dùng lại publicKeySchema.
// A GĐ9: bỏ encPrivateKey. Server chỉ nhận hai khóa CÔNG KHAI; bản bọc khóa bí mật nằm lại trong
// trình duyệt đã tạo khóa (client/src/crypto/deviceKeys.js). strict(): trình duyệt cũ còn gửi kèm
// encPrivateKey thì bị 400, server không lỡ tay nhận giữ khóa bí mật của ai.
export const putKeysSchema = z
  .object({
    publicKey: publicKeySchema,
    signingPublicKey: publicKeySchema,
  })
  .strict();

// ---------- Quản trị (M02-R11, R14) ----------

const ROLES = ['ADMIN', 'LEADER', 'STAFF'];
const clearanceSchema = z.number().int().min(1).max(3);
// Số trang trong query string (chuỗi) → số nguyên dương
const pageSchema = z.coerce.number().int().min(1).max(100_000).default(1);

/** Vai trò và cấp mật phải khớp nhau: luật ở domain/user.js, ở đây chỉ báo lỗi theo kiểu zod. */
function checkRoleClearance(role, clearance, ctx) {
  const problem = roleClearanceProblem(role, clearance);
  if (problem) ctx.addIssue({ code: 'custom', path: ['clearance'], message: problem });
}

export const createUserSchema = z
  .object({
    // 4-32 ký tự a-z, 0-9, dấu chấm, gạch dưới (cột username VARCHAR(32))
    username: z
      .string()
      .regex(/^[a-z0-9_.]{4,32}$/, 'Tên đăng nhập 4-32 ký tự a-z, 0-9, dấu chấm, gạch dưới'),
    displayName: z.string().trim().min(1).max(100),
    role: z.enum(ROLES),
    clearance: clearanceSchema.nullable().optional(),
  })
  .strict()
  .superRefine((v, ctx) => checkRoleClearance(v.role, v.clearance, ctx));

// Trạng thái chỉ đặt được ACTIVE/DISABLED; LOCKED do cơ chế khóa tự đặt, gỡ bằng /unlock
export const patchUserSchema = z
  .object({
    role: z.enum(ROLES).optional(),
    clearance: clearanceSchema.nullable().optional(),
    status: z.enum(['ACTIVE', 'DISABLED']).optional(),
  })
  .strict()
  .refine(v => Object.keys(v).length > 0, 'Cần ít nhất một trường cần đổi');

export const listUsersQuery = z
  .object({
    q: z.string().trim().min(1).max(64).optional(),
    role: z.enum(ROLES).optional(),
    status: z.enum(['ACTIVE', 'LOCKED', 'DISABLED']).optional(),
    page: pageSchema,
  })
  .strict();

export const accessLogsQuery = z
  .object({
    userId: z.string().uuid().optional(),
    event: z.enum(ACCESS_EVENTS).optional(),
    from: z.coerce.date().optional(),
    to: z.coerce.date().optional(),
    page: pageSchema,
  })
  .strict()
  .refine(v => !v.from || !v.to || v.from < v.to, { message: 'from phải trước to', path: ['from'] });
