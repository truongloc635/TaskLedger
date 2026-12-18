// Kết nối MySQL của phần identity (GĐ2c): schema taskledger_identity, tài khoản identity_app. Tài khoản
// này chỉ có quyền trên schema của identity, không đọc được bảng nhiệm vụ.
import { createDatabase } from '../../../platform/pool.js';
import { config } from '../../../platform/config.js';

export const { pool, query, withTransaction, ping } = createDatabase('identity', config.databases.identity);
