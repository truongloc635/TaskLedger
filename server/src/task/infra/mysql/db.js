// Kết nối MySQL của phần nhiệm vụ (GĐ2c): schema taskledger_task, tài khoản task_app. Tài khoản này
// chỉ có quyền trên schema của task, không đọc được bảng users: cần gì về người dùng thì hỏi identity.
import { createDatabase } from '../../../platform/pool.js';
import { config } from '../../../platform/config.js';

export const { pool, query, withTransaction, ping } = createDatabase('task', config.databases.task);
