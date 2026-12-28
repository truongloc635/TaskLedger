// Truy vấn cho BẢN SAO IPFS (A GĐ1 bản sao): đọc một đoạn nhật ký mới kèm ảnh chụp các nhiệm vụ liên
// quan, và sổ replica_bundles (database/09_replica.sql).
//
// Không đưa chat (bảng messages) vào gói: thiết kế cố ý XÓA chat khi nhiệm vụ kết thúc, chỉ giữ
// chat_digest trong dòng tasks. Sao lưu chat ra nơi không xóa được sẽ phá đúng thiết kế đó.
import { pool, query } from './db.js';

/**
 * Đổi một dòng MySQL thành object JSON thuần, để canonicalJson ra cùng một chuỗi ở mọi nơi:
 * Date -> chuỗi ISO (canonicalJson không tự đổi Date, sẽ ra "{}"). Cột JSON mysql2 đã tự đọc thành
 * object, cột số và chuỗi giữ nguyên.
 */
function plainRow(row) {
  return Object.fromEntries(
    Object.entries(row).map(([column, value]) => [
      column,
      value instanceof Date ? value.toISOString() : value,
    ]),
  );
}

/** Dòng task_events -> dạng mà computeTaskEventHash (shared/src/auditChain.js) nhận. */
function eventOf(eventRow) {
  return {
    id: Number(eventRow.id),
    taskId: eventRow.task_id,
    action: eventRow.action,
    actorId: eventRow.actor_id,
    dataHash: eventRow.data_hash,
    signature: eventRow.signature,
    signedAt: eventRow.signed_at ? eventRow.signed_at.toISOString() : null,
    prevHash: eventRow.prev_hash,
    entryHash: eventRow.entry_hash,
    createdAt: eventRow.created_at.toISOString(),
  };
}

/** Gom các dòng theo nhiệm vụ: Map taskId -> [dòng, ...]. Cột chứa id nhiệm vụ mặc định là task_id. */
function groupByTask(rows, taskColumn = 'task_id') {
  const groups = new Map();
  for (const { [taskColumn]: taskId, ...row } of rows) {
    if (!groups.has(taskId)) groups.set(taskId, []);
    // Giữ lại task_id trong dòng (bỏ cột phụ owner_task_id): khôi phục cần đúng các cột của bảng
    groups.get(taskId).push(plainRow(taskColumn === 'task_id' ? { task_id: taskId, ...row } : row));
  }
  return groups;
}

/**
 * Đoạn nhật ký ngay sau dòng afterEventId (tối đa `limit` dòng), cùng ảnh chụp HIỆN TẠI của mọi nhiệm
 * vụ có dòng trong đoạn. Đọc tất cả trong MỘT snapshot: nhật ký và ảnh chụp khớp đúng một thời điểm.
 *
 * Vì sao chụp nhiệm vụ "bị đụng" là đủ: mọi lần đổi trạng thái (giao, nhận, nộp, phản hồi, duyệt,
 * hủy) đều sinh một dòng nhật ký. Khi khôi phục, nạp các gói theo thứ tự thì ảnh chụp mới nhất của
 * mỗi nhiệm vụ đè lên ảnh cũ.
 * Nhiệm vụ đã bị xóa khỏi bảng tasks (chỉ có ở dữ liệu test) thì không có ảnh chụp, nhật ký vẫn đủ.
 *
 * @returns {Promise<{ events: object[], tasks: object[], eventCount: number }>}
 */
export async function readSegmentAfter(afterEventId, limit) {
  const connection = await pool.getConnection();
  try {
    await connection.query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');
    // query (không phải execute): mysql2 execute không nhận LIMIT dạng tham số ?, còn query thì thay
    // tham số ở phía client và vẫn tự thoát giá trị như mọi câu tham số hóa khác.
    const [eventRows] = await connection.query(
      `SELECT id, task_id, action, actor_id, data_hash, signature, signed_at, prev_hash, entry_hash, created_at
       FROM task_events WHERE id > ? ORDER BY id LIMIT ?`,
      [afterEventId, Number(limit)],
    );
    if (eventRows.length === 0) {
      await connection.query('COMMIT');
      return { events: [], tasks: [], eventCount: 0 };
    }
    const lastEventId = Number(eventRows.at(-1).id);
    const [[countRow]] = await connection.execute(
      'SELECT COUNT(*) AS event_count FROM task_events WHERE id <= ?',
      [lastEventId],
    );

    // Câu IN (?) với danh sách: dùng query (mysql2 tự trải mảng), execute không làm được việc này.
    const taskIds = [...new Set(eventRows.map(eventRow => eventRow.task_id))].sort();
    const [taskRows] = await connection.query('SELECT * FROM tasks WHERE id IN (?) ORDER BY id', [taskIds]);
    const [memberRows] = await connection.query(
      'SELECT * FROM task_members WHERE task_id IN (?) ORDER BY task_id, user_id',
      [taskIds],
    );
    const [feedbackRows] = await connection.query(
      'SELECT * FROM task_feedbacks WHERE task_id IN (?) ORDER BY task_id, id',
      [taskIds],
    );
    const [submissionRows] = await connection.query(
      'SELECT * FROM submissions WHERE task_id IN (?) ORDER BY task_id, version',
      [taskIds],
    );
    // File đính kèm có hai đường gắn: file của form giao việc có task_id, còn file của bài nộp chỉ có
    // submission_id (task_id để NULL, xem attachmentRepository.js). Lấy cả hai, quy về nhiệm vụ chứa nó.
    const [attachmentRows] = await connection.query(
      `SELECT attachments.*, COALESCE(attachments.task_id, submissions.task_id) AS owner_task_id
       FROM attachments
       LEFT JOIN submissions ON submissions.id = attachments.submission_id
       WHERE attachments.task_id IN (?) OR submissions.task_id IN (?)
       ORDER BY attachments.id`,
      [taskIds, taskIds],
    );
    const attachments = groupByTask(attachmentRows, 'owner_task_id');
    await connection.query('COMMIT');

    const members = groupByTask(memberRows);
    const feedbacks = groupByTask(feedbackRows);
    const submissions = groupByTask(submissionRows);
    const tasks = taskRows.map(taskRow => ({
      task: plainRow(taskRow),
      members: members.get(taskRow.id) ?? [],
      feedbacks: feedbacks.get(taskRow.id) ?? [],
      submissions: submissions.get(taskRow.id) ?? [],
      attachments: attachments.get(taskRow.id) ?? [],
    }));
    return { events: eventRows.map(eventOf), tasks, eventCount: Number(countRow.event_count) };
  } finally {
    connection.release();
  }
}

/** Dòng replica_bundles -> object cho use case. */
function bundleRecordOf(row) {
  return {
    seq: Number(row.seq),
    cid: row.cid,
    fromEventId: Number(row.from_event_id),
    lastEventId: Number(row.last_event_id),
    eventCount: Number(row.event_count),
    lastEntryHash: row.last_entry_hash,
    bundleSha256: row.bundle_sha256,
    sizeBytes: Number(row.size_bytes),
    createdAt: row.created_at,
  };
}

/** Gói mới nhất đã ghi sổ, hoặc null nếu chưa có gói nào. */
export async function readLatestBundle() {
  const [row] = await query('SELECT * FROM replica_bundles ORDER BY seq DESC LIMIT 1');
  return row ? bundleRecordOf(row) : null;
}

/** `limit` gói mới nhất, mới trước. */
export async function listRecentBundles(limit) {
  // pool.query thay cho query (execute) vì LIMIT ?, như readSegmentAfter
  const [rows] = await pool.query('SELECT * FROM replica_bundles ORDER BY seq DESC LIMIT ?', [Number(limit)]);
  return rows.map(bundleRecordOf);
}

/** Ghi sổ một gói vừa đưa lên IPFS. seq là khóa chính: hai lượt cùng ghi một số thì lượt sau lỗi. */
export async function insertBundle(record) {
  await query(
    `INSERT INTO replica_bundles
       (seq, cid, from_event_id, last_event_id, event_count, last_entry_hash, bundle_sha256, size_bytes, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      record.seq,
      record.cid,
      record.fromEventId,
      record.lastEventId,
      record.eventCount,
      record.lastEntryHash,
      record.bundleSha256,
      record.sizeBytes,
      new Date(record.createdAt),
    ],
  );
}
