// Tạo kết nối MySQL (gói M01, GĐ2c microservice). Mọi truy vấn PHẢI tham số hóa bằng dấu ?.
//
// GĐ2c: mỗi phần có database (schema) RIÊNG và tài khoản MySQL RIÊNG:
//   identity -> schema taskledger_identity, tài khoản identity_app  (identity/infra/mysql/db.js)
//   task     -> schema taskledger_task,     tài khoản task_app      (task/infra/mysql/db.js)
// File này chỉ có hàm createDatabase dùng chung; mỗi phần tự gọi với cấu hình của mình. Nhờ vậy code
// của task không thể lỡ tay đọc bảng users: tài khoản task_app không có quyền gì trên taskledger_identity.
//
//   const rows = await query('SELECT id FROM users WHERE username = ?', [username]);
//   await withTransaction(async conn => { await conn.execute('UPDATE ...', [...]); });
import mysql from 'mysql2/promise';

/**
 * @param {string} name  tên phần, chỉ để báo lỗi ("identity", "task")
 * @param {{ host: string, port: number, database: string, user: string, password: string, allowPublicKeyRetrieval: boolean, passwordEnvName: string }} options
 */
export function createDatabase(name, { passwordEnvName, ...connectionOptions }) {
  if (!connectionOptions.password) {
    console.error(
      `Thiếu ${passwordEnvName} trong .env (mật khẩu MySQL của phần ${name}). Chạy: npm run env:init`,
    );
    process.exit(1);
  }

  const pool = mysql.createPool({
    ...connectionOptions,
    connectionLimit: 10,
    timezone: 'Z', // mọi thời gian là UTC
    charset: 'utf8mb4',
    multipleStatements: false, // chặn chạy nhiều câu lệnh trong một lần gọi
    dateStrings: false, // DATETIME trả về Date (UTC), không phải chuỗi (M01-R05)
    supportBigNumbers: true,
  });

  async function query(sql, params = []) {
    const [rows] = await pool.execute(sql, params);
    return rows;
  }

  /**
   * Chạy fn trong một transaction. Lỗi ở bất kỳ đâu thì ROLLBACK toàn bộ.
   *
   * conn.afterCommit(callback): hẹn một việc CHỈ chạy sau khi COMMIT thành công (M08 GĐ7). Dùng cho
   * việc không hoàn tác được, như gửi tin realtime: gửi bên trong transaction mà sau đó rollback thì
   * người dùng đã thấy một điều không xảy ra. Rollback thì các việc đã hẹn bị bỏ.
   * Việc hẹn bị lỗi chỉ ghi log: dữ liệu đã commit rồi, không được báo "thất bại" sai sự thật.
   *
   * Transaction chỉ trong MỘT schema: không có transaction nào trải qua cả identity và task (đó là
   * lý do chat ở lại task-service: purgeChat phải chung transaction với việc đóng nhiệm vụ).
   */
  async function withTransaction(fn) {
    const conn = await pool.getConnection();
    const afterCommitCallbacks = [];
    conn.afterCommit = callback => afterCommitCallbacks.push(callback);
    let result;
    try {
      await conn.beginTransaction();
      result = await fn(conn);
      await conn.commit();
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      delete conn.afterCommit; // kết nối quay về pool, lần mượn sau không được thấy hàm của lần này
      conn.release();
    }
    for (const callback of afterCommitCallbacks) {
      try {
        await callback();
      } catch (callbackError) {
        console.error('Lỗi ở việc chạy sau COMMIT:', callbackError);
      }
    }
    return result;
  }

  async function ping() {
    try {
      await query('SELECT 1');
      return true;
    } catch {
      return false;
    }
  }

  return { pool, query, withTransaction, ping };
}
