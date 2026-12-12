// Schema zod cho body của nhóm /auth (mục 10.4: mọi body kiểm tra bằng schema strict).
// .strict(): có trường lạ là từ chối, không âm thầm bỏ qua.
import { z } from 'zod';
import { PASSWORD_MAX } from '@taskledger/shared';
import { ACCESS_EVENTS } from '../db/accessLogs.js';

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

const b64 = z.string().regex(/^[A-Za-z0-9+/]+={0,2}$/, 'Phải là chuỗi base64');
const b64url = z.string().regex(/^[A-Za-z0-9_-]+$/, 'Phải là chuỗi base64url');
/** Chuỗi base64 giải mã ra đúng (hoặc trong khoảng) số byte cho trước. */
const b64Bytes = (min, max = min) =>
  b64.refine(
    s => {
      const n = Buffer.from(s, 'base64').length;
      return n >= min && n <= max;
    },
    `Phải dài ${min === max ? min : `${min}-${max}`} byte`,
  );

// Khóa công khai ECDH P-256 dạng JWK, đúng như Web Crypto exportKey('jwk') trả về.
// .strict() đồng thời chặn gửi nhầm khóa BÍ MẬT (JWK của khóa bí mật có thêm trường "d").
export const publicKeySchema = z
  .object({
    kty: z.literal('EC'),
    crv: z.literal('P-256'),
    x: b64url.length(43), // 32 byte
    y: b64url.length(43),
    ext: z.boolean().optional(),
    key_ops: z.array(z.string().max(20)).max(4).optional(),
  })
  .strict();

// Khóa bí mật đã bọc bằng mật khẩu khóa: AES-256-GCM, khóa lấy từ PBKDF2-SHA256(salt 16 byte,
// 310000 vòng). Server chỉ lưu và trả lại, không bao giờ mở được.
export const encPrivateKeySchema = z
  .object({
    ct: b64Bytes(32, 512), // JWK/PKCS8 của khóa P-256 đã mã hóa, kèm tag 16 byte
    iv: b64Bytes(12),
    salt: b64Bytes(16),
    iterations: z.number().int().min(310_000).max(5_000_000),
  })
  .strict();

// A GĐ6: thêm signingPublicKey, khóa ký CÔNG KHAI ECDSA P-256. Cùng dạng JWK với khóa ECDH (kty EC,
// crv P-256, x, y), nên dùng lại publicKeySchema. Khóa ký bí mật nằm trong encPrivateKey.
export const putKeysSchema = z
  .object({
    publicKey: publicKeySchema,
    encPrivateKey: encPrivateKeySchema,
    signingPublicKey: publicKeySchema,
  })
  .strict();

// ---------- Quản trị (M02-R11, R14) ----------

const ROLES = ['ADMIN', 'LEADER', 'STAFF'];
const clearanceSchema = z.number().int().min(1).max(3);
// Số trang trong query string (chuỗi) → số nguyên dương
const pageSchema = z.coerce.number().int().min(1).max(100_000).default(1);

/** Vai trò và cấp mật phải khớp nhau (ràng buộc chk_users_clearance của bảng users). */
export function checkRoleClearance(role, clearance, ctx) {
  if (role === 'ADMIN' && clearance != null) {
    ctx.addIssue({ code: 'custom', path: ['clearance'], message: 'Quản trị viên không có cấp mật' });
  }
  if (role !== 'ADMIN' && clearance == null) {
    ctx.addIssue({ code: 'custom', path: ['clearance'], message: 'Lãnh đạo, Nhân viên phải có cấp mật 1-3' });
  }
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
