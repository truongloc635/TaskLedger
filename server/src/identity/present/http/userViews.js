// Đổi dòng bảng users sang dạng trả cho client (identity/present). Chỉ những trường được phép trả ra
// ngoài: không bao giờ có password_hash, bí mật 2FA.
import { hasKeys } from '../../domain/user.js';

/** Dạng trả cho chính người dùng (đăng nhập, /auth/me). */
export const toPublicUser = user => ({
  id: user.id,
  username: user.username,
  displayName: user.display_name,
  role: user.role,
  clearance: user.clearance,
  // hasKeys cho biết còn phải làm bước 3 của SC03 (tạo cặp khóa) hay sang thẳng SC04 (mở khóa).
  // Chỉ là có hay không, không trả khóa ra ở đây.
  hasKeys: hasKeys(user),
});

/** Dạng trả cho màn hình quản trị (SC14). */
export const toAdminUser = user => ({
  id: user.id,
  username: user.username,
  displayName: user.display_name,
  role: user.role,
  clearance: user.clearance,
  status: user.status,
  mustChangePassword: Boolean(user.must_change_password),
  totpEnabled: Boolean(user.totp_enabled),
  hasKeys: Boolean(user.has_keys),
  failedLoginCount: user.failed_login_count,
  lockCount: user.lock_count,
  lockedUntil: user.lock_until && new Date(user.lock_until) > new Date() ? user.lock_until : null,
  lastLoginAt: user.last_login_at,
  createdAt: user.created_at,
});
