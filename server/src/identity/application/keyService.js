// Use case khóa mã hóa của chính người gọi (identity/application; M02-R10, US-02 bước 3, SC03, SC04).
//
// A GĐ9: server CHỈ nhận và trả hai khóa CÔNG KHAI. Khóa bí mật (đã bọc bằng mật khẩu khóa) nằm lại
// trên thiết bị đã tạo khóa, không bao giờ lên server.
import { appError, ERROR_KIND } from '../../platform/errors.js';
import { assertValidKeyPair } from '../domain/keys.js';

/** @param {{ users: import('./port/ports.js').UserRepository }} deps */
export function makeKeyService({ users }) {
  return {
    /**
     * Đặt cặp khóa công khai. Chỉ đặt được MỘT lần: thay khóa là mất quyền đọc mọi nhiệm vụ đã mã hóa
     * cho khóa cũ, và kẻ cắp được phiên cũng không thay được bằng khóa của mình.
     */
    async setKeys(userId, { publicKey, signingPublicKey }) {
      assertValidKeyPair(publicKey, signingPublicKey);
      if (!(await users.setKeysOnce(userId, publicKey, signingPublicKey))) {
        throw appError(
          ERROR_KIND.CONFLICT,
          'KEYS_ALREADY_SET',
          'Tài khoản đã có khóa mã hóa, không thể đặt lại.',
        );
      }
      return { publicKey, signingPublicKey };
    },

    /** Hai khóa công khai đang dùng. Màn mở khóa (SC04) dùng để đối chiếu với bản bọc trên thiết bị. */
    async getKeys(userId) {
      const row = await users.findKeys(userId);
      if (!row?.public_key)
        throw appError(ERROR_KIND.NOT_FOUND, 'KEYS_NOT_SET', 'Tài khoản chưa tạo khóa mã hóa.');
      return {
        publicKey: row.public_key,
        signingPublicKey: row.signing_public_key, // null: tài khoản tạo khóa trước GĐ6
      };
    },
  };
}
