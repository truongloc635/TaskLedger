// PORT của lớp application (identity): mô tả "tôi cần gì từ bên ngoài", KHÔNG cài đặt.
//
// File này chỉ có mô tả kiểu (JSDoc) để đọc và để editor gợi ý; JavaScript không có interface thật.
// Cài đặt nằm ở infra/, được nối vào use case ở identity/wiring.js:
//
//   Port              Cài đặt hiện tại                                Sau này có thể thay bằng
//   UserRepository    infra/mysql/userRepository.js                   (schema riêng ở GĐ2)
//   SessionStore      infra/sessionStore.js
//   AccessLog         infra/mysql/accessLogRepository.js
//   PasswordHasher    infra/security/passwordHasher.js (argon2)
//   TokenService      infra/security/tokens.js (JWT)
//   TotpService       infra/security/totp.js (otplib)
//   TaskContext       infra/inprocess/taskContext.js (gọi hàm)      adapter gọi HTTP sang task-service
//
// Vì sao phải có port: use case (ví dụ đăng nhập) chỉ cần "kiểm được mật khẩu", không cần biết đó là
// argon2. Test use case thì truyền vào bản giả; đổi cách cài thì use case không đổi.

/**
 * Client đang gọi, để ghi nhật ký. present lấy từ req (present/http/client.js).
 * @typedef {{ ip?: string, userAgent?: string }} Client
 */

/**
 * Dòng bảng users (tên cột snake_case như trong database).
 * @typedef {Record<string, any>} UserRow
 */

/**
 * @typedef {object} UserRepository
 * @property {(username: string) => Promise<UserRow|null>} findByUsername
 * @property {(id: string) => Promise<UserRow|null>} findById
 * @property {(id: string) => Promise<UserRow|null>} findAdminView
 * @property {(userId: string, decide: (row: UserRow) => {changes: object|null, state: object|null}) => Promise<object|null>} recordLoginFailure
 * @property {(userId: string) => Promise<UserRow|null>} readLockFieldsAfterPendingFailures
 * @property {(userId: string) => Promise<void>} resetLoginCounters
 * @property {(id: string, encSecret: string) => Promise<boolean>} setPendingTotpSecret
 * @property {(id: string) => Promise<void>} enableTotp
 * @property {(id: string, passwordHash: string) => Promise<void>} updatePassword
 * @property {(id: string, publicKey: object, signingPublicKey: object) => Promise<boolean>} setKeysOnce
 * @property {(id: string) => Promise<UserRow|null>} findKeys
 * (và các hàm quản trị: listUsers, insertUser, updateRoleClearanceStatus, unlockUser, setTempPassword,
 *  retireUserKeys, listStaffForAssignment, findTaskMemberCandidate; danh bạ cho phần nhiệm vụ:
 *  findAccessProfile, findDisplayNames, findSigningKeyHistory, findReplicaProfiles)
 */

/**
 * @typedef {object} SessionStore
 * @property {(userId: string) => Promise<{familyId: string, access: string, refresh: string}>} createSession
 * @property {(refresh: string) => Promise<{status: 'OK'|'REUSED'|'INVALID', userId?: string, access?: string, refresh?: string}>} rotateSession
 * @property {(args: {sid?: string, userId?: string, refresh?: string}) => Promise<string|null>} endSession
 * @property {(userId: string) => Promise<unknown>} endAllSessions
 * @property {(userId: string, keepSid: string) => Promise<unknown>} endOtherSessions
 * @property {(sid: string, userId: string) => Promise<boolean>} isSessionAlive
 */

/**
 * @typedef {object} AccessLog
 * @property {(event: string, who: {userId?: string, username: string, targetId?: string}, client?: Client) => Promise<void>} recordAccess
 * @property {(filter: object) => Promise<{items: object[], total: number}>} listAccessLogs
 */

/**
 * @typedef {object} PasswordHasher
 * @property {(password: string) => Promise<string>} hashPassword
 * @property {(hash: string|null|undefined, password: string) => Promise<boolean>} verifyPassword
 */

/**
 * @typedef {object} TokenService
 * @property {(token: string) => {userId: string, sid: string}|null} verifyAccessToken
 * @property {(userId: string, passwordHash: string) => string} signPre2faToken
 * @property {(token: string, currentPasswordHash: string) => string|null} verifyPre2faToken
 * @property {(token: string) => string|null} pre2faSubject
 */

/**
 * @typedef {object} TotpService
 * @property {() => string} newSecret
 * @property {(secret: string, userId: string) => string} encryptSecret
 * @property {(username: string, secret: string) => Promise<{otpauthUrl: string, qrDataUrl: string}>} provisioning
 * @property {(user: UserRow, code: string) => Promise<boolean>} verifyAndConsume
 */

/**
 * @typedef {object} TaskContext
 * @property {(userId: string, level: number) => Promise<{id: string, classification: number, status: string}[]>} findOpenTasksAbove
 * @property {(userId: string) => Promise<void>} disconnectUser
 */

export {};
