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

export async function withTransaction(fn) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

export async function ping() {
  try {
    await query('SELECT 1');
    return true;
  } catch {
    return false;
  }
}
