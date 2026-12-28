// Nối dây cho phần nhiệm vụ: lắp cài đặt ở infra/ vào use case ở application/.
//
// Đây là chỗ DUY NHẤT biết cả hai phía (giống identity/wiring.js). Muốn đổi một cài đặt, ví dụ GĐ2
// thay userDirectory gọi hàm bằng bản gọi HTTP sang identity-service, thì chỉ sửa file này.
import { withTransaction } from './infra/mysql/db.js';
import * as taskRepository from './infra/mysql/taskRepository.js';
import * as submissionRepository from './infra/mysql/submissionRepository.js';
import * as attachmentRepository from './infra/mysql/attachmentRepository.js';
import * as taskEventRepository from './infra/mysql/taskEventRepository.js';
import * as messageRepository from './infra/mysql/messageRepository.js';
import * as wsTicketRepository from './infra/mysql/wsTicketRepository.js';
import * as replicaRepository from './infra/mysql/replicaRepository.js';
import * as ipfsClient from './infra/ipfs/ipfsClient.js';
import * as serverSigningKey from './infra/security/serverSigningKey.js';
import * as fileStorage from './infra/storage/fileStorage.js';
import * as connections from './infra/realtime/connections.js';
import * as rooms from './infra/realtime/rooms.js';
import * as chatClosing from './infra/realtime/chatClosing.js';
import { userDirectory, accessLog } from './infra/identity.js';
import { makeTaskAccess } from './application/taskAccess.js';
import { makeReceiptIssuer } from './application/receipts.js';
import { makeTaskActionRunner } from './application/taskActionRunner.js';
import { makeTaskService } from './application/taskService.js';
import { makeAttachmentService } from './application/attachmentService.js';
import { makeAuditService } from './application/auditService.js';
import { makeWsTicketService } from './application/wsTicketService.js';
import { makeOverdueService } from './application/overdueService.js';
import { makeChatService } from './application/chatService.js';
import { makeReplicaService } from './application/replicaService.js';
import { config } from '../platform/config.js';

/**
 * Port Realtime, cài bằng phòng chat và kết nối WebSocket trong infra/realtime.
 * Là một object (không phải các hàm rời): use case gọi realtime.notifyUser(...) LÚC CHẠY, nên test thay
 * được một hàm bằng hàm giả có ghi lại lời gọi (realtime.notifyUser = ...), rồi trả lại bản gốc.
 * @type {import('./application/port/ports.js').Realtime}
 */
export const realtime = {
  broadcastToTask: (taskId, message) => rooms.broadcastToRoom(taskId, message),
  notifyUser: (userId, notification) => connections.notifyUser(userId, notification),
  computeChatDigest: taskId => chatClosing.computeChatDigest(taskId),
  purgeChat: (connection, taskId) => chatClosing.purgeChat(connection, taskId),
  unlockChat: taskId => rooms.unlockRoom(taskId),
};

const deps = {
  tasks: taskRepository,
  submissions: submissionRepository,
  attachments: attachmentRepository,
  taskEvents: taskEventRepository,
  messages: messageRepository,
  wsTickets: wsTicketRepository,
  signer: serverSigningKey,
  files: fileStorage,
  directory: userDirectory,
  accessLog,
  realtime,
  transaction: withTransaction,
};
deps.access = makeTaskAccess(deps);
deps.issueEventReceipt = makeReceiptIssuer(deps);
deps.runner = makeTaskActionRunner(deps);

export const taskService = makeTaskService(deps);
export const attachmentService = makeAttachmentService(deps);
export const auditService = makeAuditService(deps);
export const wsTicketService = makeWsTicketService(deps);
export const overdueService = makeOverdueService(deps);
export const chatService = makeChatService(deps);
// A GĐ1 bản sao: đóng nhật ký thành gói, đưa lên IPFS cho node của bên khác giữ
export const replicaService = makeReplicaService({
  replicas: replicaRepository,
  ipfs: ipfsClient,
  signer: serverSigningKey,
  taskEvents: taskEventRepository,
  directory: userDirectory,
  files: fileStorage,
  maxEventsPerBundle: config.replica.maxEventsPerBundle,
});
// Khóa công khai của server (GET /server-key) và kiểm chữ ký server (test)
export const serverSigner = serverSigningKey;

/**
 * Những gì phần identity cần hỏi phần nhiệm vụ (port TaskContext bên identity):
 *   findOpenTasksAbove: chặn hạ cấp mật khi người đó còn nhiệm vụ cấp cao đang chạy (M05-R12);
 *   disconnectUser: đóng kết nối chat khi tài khoản bị vô hiệu hóa, đổi vai trò, cấp lại khóa (M02-R13).
 * GĐ2 hai hàm này thành API nội bộ của task-service.
 */
export const identityHooks = {
  findOpenTasksAbove: (userId, level) => taskRepository.findOpenTasksAbove(userId, level),
  disconnectUser: userId => connections.disconnectUser(userId),
};

/**
 * Những gì phần ledger cần hỏi phần nhiệm vụ (port TaskLog bên ledger, A GĐ3): đầu chuỗi nhật ký lúc
 * này để neo, hash hiện tại của một dòng để so với mốc trên chain, và kiểm cả chuỗi hash (GĐ5).
 * Chỉ có số dòng và hash, không có nội dung nhiệm vụ nào. GĐ2 thành API nội bộ của task-service.
 */
export const ledgerHooks = {
  readChainHead: () => taskEventRepository.readChainHeadSnapshot(),
  findEntryHash: eventId => taskEventRepository.findTaskEventEntryHash(eventId),
  verifyLog: () => taskEventRepository.verifyTaskEventLog(),
};
