// PORT của phần nhiệm vụ: những thứ lớp application CẦN nhưng không tự làm (đọc ghi database, gửi
// realtime, ký bằng khóa server, cất file, hỏi phần identity). Chỉ là mô tả bằng JSDoc: JavaScript
// không có interface, nên "port" ở đây là bản hợp đồng để người đọc và để infra cài đúng.
//
// Ai cài port nào (nối dây ở task/wiring.js):
//   TaskRepository, SubmissionRepository, AttachmentRepository, TaskEventRepository,
//   MessageRepository, WsTicketRepository   -> infra/mysql/*Repository.js
//   Realtime                                 -> infra/realtime (phòng chat, kết nối WebSocket)
//   ServerSigner                             -> infra/security/serverSigningKey.js
//   FileStorage                              -> infra/storage/fileStorage.js
//   UserDirectory, AccessLog                 -> infra/inprocess/identity.js (gọi sang phần identity)
//   Transaction                              -> infra/mysql/db.js withTransaction (schema taskledger_task)
//
// Không câu SQL nào của phần nhiệm vụ đọc bảng của phần identity (users, retired_user_keys): cần tên,
// vai trò, khóa của ai thì hỏi UserDirectory (GĐ1d). Nhờ vậy GĐ2 tách database được.
//
// Quy ước tên cột: repository trả DÒNG database (snake_case như leader_id, member ids ở memberIds).
// Đổi sang dạng camelCase cho trình duyệt là việc của present (chọn rõ từng trường được đi ra ngoài).

/**
 * @typedef {object} TaskRepository
 * @property {(connection: object, task: object) => Promise<void>} insertTask
 * @property {(connection: object, member: {taskId: string, userId: string, keyWrap: object}) => Promise<void>} insertTaskMember
 * @property {(taskId: string) => Promise<object|null>} findTaskForPolicy  nhiệm vụ kèm memberIds
 * @property {(taskId: string, userId: string) => Promise<object|null>} findMemberKeyWrap
 * @property {(taskId: string) => Promise<object[]>} findTaskFeedbacks
 * @property {(options: object) => Promise<{taskRows: object[], total: number}>} listTasksForLeader
 * @property {(options: object) => Promise<{taskRows: object[], total: number}>} listTasksForStaff
 * @property {(options: object) => Promise<{taskRows: object[], total: number}>} listArchivedTasks
 * @property {(scope: object) => Promise<object[]>} countTasksByGroup  đếm theo trạng thái, cấp mật (SC06B)
 * @property {(scope: object, range: {from: Date, to: Date}) => Promise<object[]>} listOpenTasksByDeadline
 * @property {(connection: object, taskId: string) => Promise<{id: string, status: string}|null>} lockTaskRow
 * @property {(connection: object, feedback: object) => Promise<number>} insertFeedback
 * @property {Function} updateTaskStatus
 * @property {Function} markTaskHasFeedback
 * @property {Function} markTaskReworked
 * @property {Function} closeTask
 * @property {() => Promise<{id: string}[]>} findOverdueTasks
 * @property {(taskId: string) => Promise<boolean>} claimOverdueNotification
 */

/**
 * @typedef {object} TaskEventRepository
 * @property {(connection: object, event: object) => Promise<{id: number, entryHash: string, prevHash: string, createdAt: Date}>} insertTaskEvent
 * @property {(taskId: string) => Promise<object[]>} listTaskEvents
 * @property {() => Promise<object>} verifyTaskEventLog
 * @property {() => Promise<{lastEventId: number, lastEntryHash: string, eventCount: number}>} readChainHeadSnapshot
 * @property {(eventId: number) => Promise<string|null>} findTaskEventEntryHash
 */

/**
 * Gửi realtime và đóng chat. Mọi hàm chỉ mang mã nhiệm vụ, trạng thái: không bao giờ mang nội dung.
 * @typedef {object} Realtime
 * @property {(taskId: string, message: object) => Promise<void>|void} broadcastToTask
 * @property {(userId: string, notification: object) => Promise<void>|void} notifyUser
 * @property {(taskId: string) => Promise<{chatDigest: string, chatCount: number}>} computeChatDigest  khóa phòng rồi tính
 * @property {(connection: object, taskId: string) => Promise<void>} purgeChat  xóa chat trong transaction
 * @property {(taskId: string) => void} unlockChat
 */

/**
 * @typedef {object} ServerSigner
 * @property {() => Promise<{publicKeyJwk: object, keyId: string}>} getServerSigningKey
 * @property {(statement: string) => Promise<string>} signWithServerKey
 * @property {(statement: string, signature: string) => Promise<boolean>} isSignedByServerKey
 */

/**
 * @typedef {object} FileStorage
 * @property {(buffer: Buffer) => Promise<string>} save   trả storageKey
 * @property {(storageKey: string) => Promise<void>} remove
 * @property {(storageKey: string) => boolean} isValidStorageKey
 */

/**
 * Phần identity nhìn từ phía nhiệm vụ.
 * @typedef {object} UserDirectory
 * @property {(userId: string) => Promise<{role: string, status: string, clearance: number, has_keys: boolean}|null>} findTaskMemberCandidate
 * @property {(userId: string) => Promise<{id: string, role: string, clearance: number, status: string, display_name: string}|null>} findAccessProfile
 * @property {(userId: string) => Promise<{public_key: object, signing_public_key: object}|null>} findKeys
 * @property {(userId: string) => Promise<object|null>} findSigningPublicKey
 * @property {(userIds: string[]) => Promise<Map<string, string>>} findDisplayNames  id -> tên hiển thị
 * @property {(userIds: string[]) => Promise<Map<string, {current: object|null, retired: {signingPublicKey: object|null, retiredAt: Date}[]}>>} findSigningKeyHistory
 * @property {(userIds: string[]) => Promise<{userRows: object[], retiredRows: object[]}>} findReplicaProfiles  phần công khai cho bản sao IPFS (A GĐ2 bản sao)
 */

/**
 * @typedef {object} AccessLog
 * @property {(event: string, who: {userId: string, username: string, targetId?: string}, client: {ip?: string, userAgent?: string}) => Promise<void>} recordAccess
 */

/**
 * Chạy hàm trong MỘT transaction, truyền connection vào; lỗi thì rollback.
 * @typedef {<T>(work: (connection: object) => Promise<T>) => Promise<T>} Transaction
 */

export {};
