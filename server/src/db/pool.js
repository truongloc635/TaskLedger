// Pool kết nối MySQL dùng chung (gói M01). Mọi truy vấn PHẢI tham số hóa bằng dấu ?.
//   const rows = await query('SELECT id FROM users WHERE username = ?', [username]);
//   await withTransaction(async conn => { await conn.execute('UPDATE ...', [...]); });
import mysql from 'mysql2/promise';
import { config } from '../config.js';

export const pool = mysql.createPool({
  ...config.mysql,
  connectionLimit: 10,
  timezone: 'Z', // mọi thời gian là UTC
  charset: 'utf8mb4',
  multipleStatements: false, // chặn chạy nhiều câu lệnh trong một lần gọi
  dateStrings: false, // DATETIME trả về Date (UTC), không phải chuỗi (M01-R05)
  supportBigNumbers: true,
});

export async function query(sql, params = []) {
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
 */
export async function withTransaction(fn) {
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

export async function ping() {
  try {
    await query('SELECT 1');
    return true;
  } catch {
    return false;
  }
}
