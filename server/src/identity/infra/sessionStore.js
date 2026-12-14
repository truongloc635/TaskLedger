// Phiên đăng nhập (identity/infra, cài đặt port SessionStore; M02-R05): access JWT 15 phút + refresh token 7 ngày, xoay vòng mỗi lần dùng.
//
//   createSession(userId)  → { familyId, access, refresh }   gọi khi đăng nhập đầy đủ thành công
//   rotateSession(refresh) → { status: 'OK', userId, access, refresh }
//                          | { status: 'REUSED', userId }     token ĐÃ XOAY VÒNG bị dùng lại: thu hồi MỌI phiên
//                          | { status: 'INVALID' }            không có, hết hạn, phiên đã đóng
//   endSession({ sid, userId, refresh }) → đăng xuất: thu hồi phiên theo mã phiên hoặc refresh token,
//                          trả userId nếu vừa đóng một phiên đang mở, null nếu không có gì để đóng
//
// Refresh token là 32 byte ngẫu nhiên; DB chỉ lưu SHA-256 của nó (lộ DB không dùng được token).
// Không cần hash chậm như mật khẩu: token có đủ 256 bit ngẫu nhiên, không thể dò.
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { withTransaction } from '../../platform/pool.js';
import {
  insertRefreshToken,
  findByHashForUpdate,
  revokeToken,
  revokeFamily,
  revokeAllForUser,
  findActiveFamily,
  revokeOtherSessions,
  wasRotated,
  isSessionActive,
} from './mysql/sessionRepository.js';
import { signAccessToken, REFRESH_TTL_SEC } from './security/tokens.js';

const hashToken = token => createHash('sha256').update(token, 'utf8').digest('hex');

async function issueRefresh(userId, familyId, db) {
  const refresh = randomBytes(32).toString('base64url');
  await insertRefreshToken(
    {
      userId,
      familyId,
      tokenHash: hashToken(refresh),
      expiresAt: new Date(Date.now() + REFRESH_TTL_SEC * 1000),
    },
    db,
  );
  return refresh;
}

export async function createSession(userId) {
  const familyId = randomUUID();
  const refresh = await issueRefresh(userId, familyId);
  return { familyId, access: signAccessToken(userId, familyId), refresh };
}

export async function rotateSession(refresh) {
  // Chặn sớm giá trị rác (cookie bị sửa) trước khi chạm DB
  if (typeof refresh !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(refresh)) return { status: 'INVALID' };

  return withTransaction(async conn => {
    const row = await findByHashForUpdate(hashToken(refresh), conn);
    if (!row) return { status: 'INVALID' };

    if (row.revoked_at) {
      // Token cuối của một phiên đã đóng (đăng xuất, đổi mật khẩu ở máy khác, bị thu hồi): thiết bị
      // kia vẫn giữ cookie và sẽ gửi lên. Chỉ từ chối; nếu coi là dùng lại thì đổi mật khẩu xong
      // sẽ tự đăng xuất luôn cả máy vừa đổi.
      if (!(await wasRotated(row.family_id, row.id, conn))) return { status: 'INVALID' };
      // Token ĐÃ XOAY VÒNG mà còn có người gửi: một trong hai bên (người dùng hoặc kẻ cắp) đang giữ
      // bản sao. Không biết bên nào là thật nên kết thúc mọi phiên của tài khoản (M02-R05).
      await revokeAllForUser(row.user_id, conn);
      return { status: 'REUSED', userId: row.user_id };
    }
    if (new Date(row.expires_at).getTime() <= Date.now()) return { status: 'INVALID' };

    await revokeToken(row.id, conn);
    const next = await issueRefresh(row.user_id, row.family_id, conn);
    return {
      status: 'OK',
      userId: row.user_id,
      familyId: row.family_id,
      access: signAccessToken(row.user_id, row.family_id),
      refresh: next,
    };
  });
}

/** Thu hồi phiên hiện tại. sid lấy từ access token hợp lệ; nếu access đã hết hạn thì tìm qua refresh. */
export async function endSession({ sid, userId, refresh }) {
  const session = sid
    ? { familyId: sid, userId }
    : typeof refresh === 'string' && refresh
      ? await findActiveFamily(hashToken(refresh))
      : null;
  if (!session) return null;
  const { affectedRows } = await revokeFamily(session.familyId);
  // Trả chủ phiên nếu thật sự vừa đóng một phiên đang mở (để ghi nhật ký LOGOUT đúng một lần)
  return affectedRows > 0 ? session.userId : null;
}
export const endAllSessions = userId => revokeAllForUser(userId);
export const endOtherSessions = (userId, currentSid) => revokeOtherSessions(userId, currentSid);
/** Phiên (sid) còn sống và đúng chủ: dùng ở mỗi request để đăng xuất, thu hồi có tác dụng ngay. */
export const isSessionAlive = (sid, userId) => isSessionActive(sid, userId);
