// Nối dây cho phần nhiệm vụ: lắp cài đặt ở infra/ vào use case ở application/.
//
// Đây là chỗ DUY NHẤT biết cả hai phía (giống identity/wiring.js). Muốn đổi một cài đặt, ví dụ GĐ2
// thay userDirectory gọi hàm bằng bản gọi HTTP sang identity-service, thì chỉ sửa file này.
import { withTransaction } from '../platform/pool.js';
import * as taskRepository from './infra/mysql/taskRepository.js';
import * as submissionRepository from './infra/mysql/submissionRepository.js';
import * as attachmentRepository from './infra/mysql/attachmentRepository.js';
import * as taskEventRepository from './infra/mysql/taskEventRepository.js';
import * as messageRepository from './infra/mysql/messageRepository.js';
import * as wsTicketRepository from './infra/mysql/wsTicketRepository.js';
import * as serverSigningKey from './infra/security/serverSigningKey.js';
import * as fileStorage from './infra/storage/fileStorage.js';
import { userDirectory, accessLog } from './infra/inprocess/identity.js';
import { integrations } from '../integrations/index.js';
import { makeTaskAccess } from './application/taskAccess.js';
import { makeReceiptIssuer } from './application/receipts.js';
import { makeTaskActionRunner } from './application/taskActionRunner.js';
import { makeTaskService } from './application/taskService.js';
import { makeAttachmentService } from './application/attachmentService.js';
import { makeAuditService } from './application/auditService.js';
import { makeWsTicketService } from './application/wsTicketService.js';
import { makeOverdueService } from './application/overdueService.js';
import { makeChatService } from './application/chatService.js';

/**
 * Port Realtime. Tạm thời đi qua integrations/index.js và đọc integrations.X LÚC GỌI (không chép hàm
 * ra lúc nạp module), để test vẫn thay được bằng hàm giả như trước. GĐ1d bỏ integrations.
 * @type {import('./application/port/ports.js').Realtime}
 */
const realtime = {
  broadcastToTask: (taskId, message) => integrations.broadcastToTask(taskId, message),
  notifyUser: (userId, notification) => integrations.notifyUser(userId, notification),
  computeChatDigest: taskId => integrations.computeChatDigest(taskId),
  purgeChat: (connection, taskId) => integrations.purgeChat(connection, taskId),
  unlockChat: taskId => integrations.unlockChat(taskId),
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
// Khóa công khai của server (GET /server-key) và kiểm chữ ký server (test)
export const serverSigner = serverSigningKey;
