// Truy cập MySQL cho TEST (GĐ2c microservice).
//
// Từ GĐ2c, identity và task có schema riêng, tài khoản riêng (database/08_split_schemas.sql). Test thì
// vẫn hay chuẩn bị dữ liệu bằng SQL thẳng: thêm user, đọc dòng nhật ký... Để không phải ghi rõ "câu này
// chạy ở schema nào" cho hơn trăm câu, query() ở đây tự chọn kết nối theo TÊN BẢNG trong câu:
//   bảng của identity (users, refresh_tokens...) -> kết nối identity_app
//   bảng của task (tasks, task_events...)        -> kết nối task_app
// Một câu dùng bảng của cả hai schema thì báo lỗi ngay: chính server cũng không làm được câu như vậy
// nữa, test phải tách thành hai câu. Cần chỉ rõ schema (câu đọc information_schema) thì dùng
// queryIn('identity' | 'task', sql, params).
import * as identityDb from '../src/identity/infra/mysql/db.js';
import * as taskDb from '../src/task/infra/mysql/db.js';

const IDENTITY_TABLES = [
  'users',
  'refresh_tokens',
  'access_logs',
  'security_events',
  'ip_bans',
  'retired_user_keys',
];
const TASK_TABLES = [
  'tasks',
  'task_members',
  'task_feedbacks',
  'submissions',
  'attachments',
  'messages',
  'task_events',
  'task_event_chain_head',
  'ws_tickets',
  'replica_bundles',
];
const databases = { identity: identityDb, task: taskDb };

/** Các schema mà một câu SQL dùng tới, dựa vào tên bảng đứng sau FROM, INTO, UPDATE, JOIN. */
function schemasUsedBy(sql) {
  const tableNames = [...sql.matchAll(/\b(?:FROM|INTO|UPDATE|JOIN)\s+`?([a-z_]+)`?/gi)].map(match =>
    match[1].toLowerCase(),
  );
  const schemas = new Set();
  for (const tableName of tableNames) {
    if (IDENTITY_TABLES.includes(tableName)) schemas.add('identity');
    if (TASK_TABLES.includes(tableName)) schemas.add('task');
  }
  return [...schemas];
}

export function queryIn(schema, sql, params = []) {
  return databases[schema].query(sql, params);
}

export function query(sql, params = []) {
  const schemas = schemasUsedBy(sql);
  if (schemas.length !== 1) {
    throw new Error(
      `test/db.js: không chọn được schema cho câu SQL (thấy: ${schemas.join(', ') || 'không bảng nào'}). ` +
        'Tách câu dùng bảng của hai service, hoặc dùng queryIn(schema, ...). Câu: ' +
        sql.slice(0, 120),
    );
  }
  return queryIn(schemas[0], sql, params);
}

export const ping = async () => (await identityDb.ping()) && (await taskDb.ping());

/** pool.end() đóng cả hai kết nối, như pool.end() của bản một schema. */
export const pool = { end: () => Promise.all([identityDb.pool.end(), taskDb.pool.end()]) };

export { identityDb, taskDb };

/**
 * Id các tài khoản thử theo mẫu LIKE của username. Dùng khi dọn dữ liệu: trước GĐ2c test viết
 * "DELETE FROM tasks WHERE leader_id IN (SELECT id FROM users ...)", giờ users và tasks khác schema nên
 * lấy id trước rồi mới xóa ở schema task.
 */
export async function testUserIds(usernameLike) {
  return (await identityDb.query('SELECT id FROM users WHERE username LIKE ?', [usernameLike])).map(
    row => row.id,
  );
}

/** Dấu ? cho câu IN (...) với danh sách id. */
export const placeholdersFor = values => values.map(() => '?').join(', ');
