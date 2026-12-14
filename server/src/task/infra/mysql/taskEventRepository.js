// Truy vấn bảng task_events: NHẬT KÝ mọi hành động trên nhiệm vụ (T1 đến T7).
//
// Bảng này thay cho blockchain của bản phi tập trung. Trước đây "lịch sử nhiệm vụ" nằm trên chain
// (sự kiện TaskEvent); giờ nằm ở đây, cùng các cột: nhiệm vụ nào, hành động gì, ai làm, hash dữ
// liệu, lúc nào.
//
// Ba lớp bảo vệ nhật ký:
//   1. Quyền: tài khoản ứng dụng chỉ có SELECT, INSERT trên bảng này (02_app_user.sql). File này cũng
//      cố ý không có UPDATE hay DELETE.
//   2. Trigger (01_schema.sql): từ chối mọi UPDATE, DELETE, kể cả của root.
//   3. Chuỗi hash (GĐ5, shared/src/auditChain.js): mỗi dòng móc vào dòng trước bằng prev_hash. Ai vượt
//      được hai lớp trên để sửa hay xóa một dòng thì verifyTaskEventLog() vẫn chỉ ra đúng dòng đó.
import { computeTaskEventHash, verifyTaskEventChain } from '@taskledger/shared';
import { pool, query } from '../../../platform/pool.js';

/**
 * Ghi một dòng nhật ký, móc vào cuối chuỗi. Nhận `connection` vì PHẢI chạy trong cùng transaction với
 * việc đổi trạng thái: hoặc cả hai cùng được ghi, hoặc không gì cả.
 *
 * Các bước, và vì sao theo đúng thứ tự này:
 *   1. SELECT ... FOR UPDATE dòng đầu chuỗi. Hai hành động chạy cùng lúc thì hành động sau phải CHỜ ở
 *      đây tới khi hành động trước COMMIT, rồi mới đọc ra đầu chuỗi mới. Không khóa thì cả hai đọc
 *      cùng một prev_hash và chuỗi rẽ làm hai nhánh (cột prev_hash UNIQUE cũng sẽ chặn, nhưng bằng
 *      một lỗi khó hiểu thay vì xếp hàng êm).
 *   2. Tự đặt created_at và tính entry_hash TRƯỚC khi INSERT.
 *   3. INSERT dòng nhật ký.
 *   4. Dời đầu chuỗi sang dòng vừa ghi.
 * Transaction rollback (ví dụ bước sau đó lỗi) thì cả dòng nhật ký lẫn việc dời đầu chuỗi cùng mất,
 * chuỗi vẫn liền.
 *
 * @param {{ value: string, signedAt: Date }} signature chữ ký ĐÃ được kiểm (assertValidActionSignature)
 * @returns {Promise<{ id: number, entryHash: string, prevHash: string, createdAt: Date }>}
 */
export async function insertTaskEvent(connection, { taskId, action, actorId, dataHash, signature }) {
  const [[chainHead]] = await connection.execute(
    'SELECT last_entry_hash FROM task_event_chain_head WHERE id = 1 FOR UPDATE',
  );
  const prevHash = chainHead.last_entry_hash;

  // Date của JavaScript vốn chỉ tới mili giây, khớp đúng cột DATETIME(3): giá trị đọc ra sau này sẽ
  // bằng đúng giá trị đã đem băm.
  const createdAt = new Date();
  const entryHash = await computeTaskEventHash({
    prevHash,
    taskId,
    action,
    actorId,
    dataHash,
    createdAt,
    signature: signature.value,
    signedAt: signature.signedAt,
  });

  const [insertResult] = await connection.execute(
    `INSERT INTO task_events
       (task_id, action, actor_id, data_hash, signature, signed_at, prev_hash, entry_hash, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [taskId, action, actorId, dataHash, signature.value, signature.signedAt, prevHash, entryHash, createdAt],
  );
  await connection.execute(
    'UPDATE task_event_chain_head SET last_event_id = ?, last_entry_hash = ? WHERE id = 1',
    [insertResult.insertId, entryHash],
  );
  return { id: insertResult.insertId, entryHash, prevHash, createdAt };
}

/**
 * Lịch sử của một nhiệm vụ, cũ trước mới sau, kèm tên người làm.
 * LEFT JOIN: tài khoản đã bị xóa thì vẫn giữ dòng nhật ký (tên là null), không làm mất lịch sử.
 *
 * Khóa ký trả kèm mỗi dòng là khóa CÒN HIỆU LỰC LÚC GHI DÒNG ĐÓ (A GĐ10), không phải khóa hiện tại:
 * người dùng được cấp lại khóa thì các dòng cũ vẫn kiểm bằng khóa cũ. Cách chọn: trong các khóa đã
 * thôi dùng của người làm, lấy khóa thôi dùng SỚM NHẤT sau thời điểm ghi dòng; không có thì khóa hiện tại.
 */
export function listTaskEvents(taskId) {
  return query(
    `SELECT task_events.id, task_events.action, task_events.actor_id, users.display_name AS actor_name,
            COALESCE(
              (SELECT retired_user_keys.signing_public_key FROM retired_user_keys
               WHERE retired_user_keys.user_id = task_events.actor_id
                 AND retired_user_keys.retired_at > task_events.created_at
               ORDER BY retired_user_keys.retired_at LIMIT 1),
              users.signing_public_key
            ) AS actor_signing_public_key,
            task_events.data_hash, task_events.signature, task_events.signed_at,
            task_events.prev_hash, task_events.entry_hash, task_events.created_at
     FROM task_events LEFT JOIN users ON users.id = task_events.actor_id
     WHERE task_events.task_id = ?
     ORDER BY task_events.id`,
    [taskId],
  );
}

/**
 * Kiểm TOÀN BỘ chuỗi nhật ký: từng dòng có móc đúng vào dòng trước không, nội dung có khớp entry_hash
 * không, dòng cuối có khớp đầu chuỗi không.
 *
 * Đọc hết bảng vào bộ nhớ: đồ án có vài nghìn dòng là cùng nên đủ. Hệ thống thật sẽ đọc theo từng
 * đợt và lưu "đã kiểm tới dòng nào" để lần sau chỉ kiểm phần mới.
 */
export async function verifyTaskEventLog() {
  // Đọc bảng nhật ký và đầu chuỗi trong CÙNG MỘT ảnh chụp (consistent snapshot). Vì sao: đọc bằng hai
  // câu rời thì một hành động COMMIT đúng lúc giữa hai câu sẽ làm đầu chuỗi "đi trước" bảng, và phép
  // kiểm báo đứt chuỗi oan. Trong snapshot, cả hai câu cùng nhìn thấy đúng một thời điểm.
  // Chỉ đọc nên không khóa gì: các hành động khác vẫn chạy bình thường trong lúc kiểm.
  const connection = await pool.getConnection();
  let eventRows;
  let chainHead;
  try {
    await connection.query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');
    [eventRows] = await connection.execute(
      `SELECT id, task_id, action, actor_id, data_hash, signature, signed_at, prev_hash, entry_hash, created_at
       FROM task_events ORDER BY id`,
    );
    [[chainHead]] = await connection.execute(
      'SELECT last_event_id, last_entry_hash FROM task_event_chain_head WHERE id = 1',
    );
    await connection.query('COMMIT');
  } finally {
    connection.release();
  }
  return verifyTaskEventChain(
    eventRows.map(eventRow => ({
      id: Number(eventRow.id),
      taskId: eventRow.task_id,
      action: eventRow.action,
      actorId: eventRow.actor_id,
      dataHash: eventRow.data_hash,
      prevHash: eventRow.prev_hash,
      entryHash: eventRow.entry_hash,
      createdAt: eventRow.created_at,
      signature: eventRow.signature,
      signedAt: eventRow.signed_at,
    })),
    { lastEventId: Number(chainHead.last_event_id), lastEntryHash: chainHead.last_entry_hash },
  );
}

/**
 * Đầu chuỗi cùng số dòng, đọc trong một snapshot để hai con số khớp nhau (A GĐ7, dùng cho mốc neo).
 * @returns {Promise<{ lastEventId: number, lastEntryHash: string, eventCount: number }>}
 */
export async function readChainHeadSnapshot() {
  const connection = await pool.getConnection();
  try {
    await connection.query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');
    const [[chainHead]] = await connection.execute(
      'SELECT last_event_id, last_entry_hash FROM task_event_chain_head WHERE id = 1',
    );
    const [[countRow]] = await connection.execute('SELECT COUNT(*) AS event_count FROM task_events');
    await connection.query('COMMIT');
    return {
      lastEventId: Number(chainHead.last_event_id),
      lastEntryHash: chainHead.last_entry_hash,
      eventCount: Number(countRow.event_count),
    };
  } finally {
    connection.release();
  }
}

/** entry_hash hiện tại của một dòng nhật ký, hoặc null nếu không còn dòng đó. */
export async function findTaskEventEntryHash(eventId) {
  const [eventRow] = await query('SELECT entry_hash FROM task_events WHERE id = ?', [eventId]);
  return eventRow?.entry_hash ?? null;
}
