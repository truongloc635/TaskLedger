// Kiểm thử kết nối MySQL (M01-R05, GĐ2c). Tự bỏ qua khi MySQL chưa chạy.
// Không tạo bảng (tài khoản ứng dụng không có quyền CREATE): dùng bảng users có sẵn của schema identity,
// mọi dòng thử có username tiền tố "m01pool_" và bị xóa ở cuối.
// GĐ2c: mỗi service một tài khoản MySQL, chỉ có quyền trên schema của mình (database/08_split_schemas.sql).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pool, ping, identityDb, taskDb } from './db.js';

const { query, withTransaction } = identityDb;

const dbUp = await ping();
const skip = !dbUp && 'MySQL chưa chạy';
const username = 'm01pool_' + Date.now().toString(36);
after(async () => {
  if (dbUp) await query('DELETE FROM users WHERE username LIKE ?', ['m01pool\\_%']);
  await pool.end();
});

const insertUser = (conn, name) =>
  conn.execute(
    "INSERT INTO users (id, username, display_name, password_hash, role, clearance) VALUES (?, ?, 'Thử pool', 'x', 'STAFF', 1)",
    [randomUUID(), name],
  );

test('mỗi service đăng nhập bằng tài khoản riêng, múi giờ UTC, utf8mb4', { skip }, async () => {
  const [taskRow] = await taskDb.query('SELECT CURRENT_USER() AS u, DATABASE() AS d');
  assert.match(taskRow.u, /^task_app@/);
  assert.equal(taskRow.d, 'taskledger_task');
  const [row] = await query(
    'SELECT CURRENT_USER() AS u, DATABASE() AS d, @@session.time_zone AS tz, ? AS s',
    ['Tuyệt mật'],
  );
  assert.match(row.u, /^identity_app@/);
  assert.equal(row.d, 'taskledger_identity');
  assert.equal(row.tz, '+00:00');
  assert.equal(row.s, 'Tuyệt mật');
});

test('query tham số hóa: dữ liệu có dấu nháy không phá câu SQL', { skip }, async () => {
  const rows = await query('SELECT id FROM users WHERE username = ?', ["' OR '1'='1"]);
  assert.deepEqual(rows, []);
});

test('không chạy được nhiều câu lệnh trong một lần gọi', { skip }, async () => {
  await assert.rejects(identityDb.pool.query('SELECT 1; SELECT 2'));
});

test('DATETIME trả về Date', { skip }, async () => {
  const [row] = await query('SELECT UTC_TIMESTAMP(3) AS t');
  assert.ok(row.t instanceof Date);
  assert.ok(Math.abs(row.t.getTime() - Date.now()) < 60_000, 'lệch giờ quá 1 phút: kiểm tra timezone');
});

test('withTransaction tự COMMIT khi hàm chạy xong', { skip }, async () => {
  const result = await withTransaction(async conn => {
    await insertUser(conn, username + 'c');
    return 'xong';
  });
  assert.equal(result, 'xong');
  assert.equal((await query('SELECT id FROM users WHERE username = ?', [username + 'c'])).length, 1);
});

test('withTransaction tự ROLLBACK và ném lại lỗi khi hàm lỗi', { skip }, async () => {
  await assert.rejects(
    withTransaction(async conn => {
      await insertUser(conn, username + 'r');
      throw new Error('lỗi giữa chừng');
    }),
    /lỗi giữa chừng/,
  );
  assert.equal((await query('SELECT id FROM users WHERE username = ?', [username + 'r'])).length, 0);
});

test(
  'GĐ2c: task_app không đọc được bảng của identity, identity_app không đọc được bảng nhiệm vụ',
  { skip },
  async () => {
    // MySQL tự chặn: code nhiệm vụ không thể JOIN sang users nữa, muốn biết gì phải hỏi identity-service.
    await assert.rejects(taskDb.query('SELECT id FROM taskledger_identity.users LIMIT 1'), {
      code: 'ER_TABLEACCESS_DENIED_ERROR',
    });
    await assert.rejects(query('SELECT id FROM taskledger_task.tasks LIMIT 1'), {
      code: 'ER_TABLEACCESS_DENIED_ERROR',
    });
  },
);

test('identity_app không sửa hay xóa được access_logs (bảng chỉ ghi thêm)', { skip }, async () => {
  await assert.rejects(query('DELETE FROM access_logs WHERE id = 0'), {
    code: 'ER_TABLEACCESS_DENIED_ERROR',
  });
  await assert.rejects(query("UPDATE access_logs SET username = 'x' WHERE id = 0"), {
    code: 'ER_TABLEACCESS_DENIED_ERROR',
  });
});
