// Nối dây cho phần identity: lắp cài đặt ở infra/ vào use case ở application/.
//
// Đây là chỗ DUY NHẤT biết cả hai phía. Use case chỉ biết port (application/port/ports.js); infra chỉ
// biết database, argon2, JWT... Muốn đổi một cài đặt (ví dụ GĐ2 thay taskContext gọi hàm bằng bản gọi
// HTTP) thì chỉ sửa file này.
import * as userRepository from './infra/mysql/userRepository.js';
import * as accessLogRepository from './infra/mysql/accessLogRepository.js';
import * as sessionStore from './infra/sessionStore.js';
import * as passwordHasher from './infra/security/passwordHasher.js';
import * as tokens from './infra/security/tokens.js';
import * as totp from './infra/security/totp.js';
import { taskContext } from './infra/inprocess/taskContext.js';
import { makeAuthService } from './application/authService.js';
import { makeAdminService } from './application/adminService.js';
import { makeKeyService } from './application/keyService.js';
import { makeDirectoryService } from './application/directoryService.js';

const deps = {
  users: userRepository,
  sessions: sessionStore,
  accessLog: accessLogRepository,
  passwords: passwordHasher,
  tokens,
  totp,
  taskContext,
};

export const authService = makeAuthService(deps);
export const adminService = makeAdminService(deps);
export const keyService = makeKeyService(deps);
export const directoryService = makeDirectoryService(deps);
// Ghi nhật ký truy cập: phần nhiệm vụ cũng dùng (TASK_OPENED, SUBMISSION_OPENED)
export const accessLog = accessLogRepository;
