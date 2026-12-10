// Truy vấn bảng tasks và task_members (gói M05-R01).
//
// Vì sao tách SQL ra khỏi route (GĐ1 viết SQL thẳng trong route):
//   - Route chỉ còn lo "luồng nghiệp vụ" (kiểm tra gì, theo thứ tự nào), đọc dễ hơn.
//   - Mọi câu SQL của một bảng nằm một chỗ: muốn kiểm tra "có câu nào ghép chuỗi không" (M05-R13)
//     hay đổi tên cột thì chỉ sửa ở đây.
//   - Các gói khác (M04, M08) cần đọc nhiệm vụ thì gọi hàm ở đây, không tự viết SQL lại.
//
// Quy tắc: CHỈ dùng dấu ? để truyền dữ liệu. Không bao giờ ghép giá trị người dùng vào câu SQL.
//
// Hàm có tham số `connection`: phải chạy TRONG một transaction (withTransaction ở pool.js truyền
// connection vào). Mọi lệnh trong cùng transaction phải đi qua CÙNG một connection; dùng query()
// bình thường thì lệnh đó chạy trên connection khác, nằm ngoài transaction, không được rollback.
import { query } from './pool.js';

/** Thêm một nhiệm vụ mới. Luôn ở trạng thái PENDING_CHAIN, chờ blockchain xác nhận (BR-09). */
export async function insertTask(connection, task) {
  await connection.execute(
    `INSERT INTO tasks (id, leader_id, submitter_id, classification, enc_title, enc_description,
                        form_hash, leader_key_wrap, deadline, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_CHAIN')`,
    [
      task.id,
      task.leaderId,
      task.submitterId,
      task.classification,
      JSON.stringify(task.encTitle), // cột kiểu JSON: truyền vào dạng chuỗi JSON
      JSON.stringify(task.encDescription),
      task.formHash,
      JSON.stringify(task.leaderKeyWrap),
      task.deadline, // đối tượng Date
    ],
  );
}

/** Thêm một thành viên vào nhiệm vụ, kèm khóa nhiệm vụ đã bọc riêng cho người đó. */
export async function insertTaskMember(connection, { taskId, userId, keyWrap }) {
  await connection.execute('INSERT INTO task_members (task_id, user_id, key_wrap) VALUES (?, ?, ?)', [
    taskId,
    userId,
    JSON.stringify(keyWrap),
  ]);
}

export async function findTaskById(taskId) {
  const taskRows = await query('SELECT * FROM tasks WHERE id = ?', [taskId]);
  return taskRows[0] || null;
}

/**
 * Nhiệm vụ kèm danh sách id thành viên: đúng dạng dữ liệu mà policy.js cần để quyết định quyền.
 * Trả null nếu không có nhiệm vụ.
 */
export async function findTaskForPolicy(taskId) {
  const task = await findTaskById(taskId);
  if (!task) return null;
  const memberRows = await query('SELECT user_id FROM task_members WHERE task_id = ?', [taskId]);
  task.memberIds = memberRows.map(memberRow => memberRow.user_id);
  return task;
}

/**
 * Khóa nhiệm vụ đã bọc cho ĐÚNG MỘT người. Vì sao không trả keyWrap của cả nhóm (GĐ1, GĐ2 trả hết):
 * mỗi keyWrap chỉ người đó mở được, nên lộ ra chưa làm mất bí mật ngay. Nhưng đó là dữ liệu của
 * người khác, người gọi không cần. Nguyên tắc "quyền tối thiểu": chỉ đưa đúng thứ người gọi cần.
 */
export async function findMemberKeyWrap(taskId, userId) {
  const memberRows = await query('SELECT key_wrap FROM task_members WHERE task_id = ? AND user_id = ?', [
    taskId,
    userId,
  ]);
  return memberRows[0]?.key_wrap ?? null;
}

/**
 * Các phản hồi "không thực hiện được" (T3), cũ trước mới sau. Lý do vẫn là bản mã.
 * Chỉ lấy phản hồi ĐÃ ĐƯỢC BLOCKCHAIN XÁC NHẬN (tx_hash có giá trị, do applyChainEvent điền ở GĐ6).
 * Phản hồi đã lưu mà người gửi chưa ký giao dịch thì coi như chưa gửi (BR-09).
 */
export async function findTaskFeedbacks(taskId) {
  return query(
    'SELECT id, user_id, enc_reason, reason_hash, created_at FROM task_feedbacks WHERE task_id = ? AND tx_hash IS NOT NULL ORDER BY created_at, id',
    [taskId],
  );
}

// ---------- Danh sách nhiệm vụ có phân trang (M05-R05) ----------

export const TASK_PAGE_SIZE = 20;

// Các cột cho màn hình danh sách. Không lấy mô tả (có thể tới 8 KB mỗi nhiệm vụ): danh sách chỉ hiện
// tiêu đề, mô tả xem ở trang chi tiết. key_wrap là khóa của CHÍNH người xem, để trình duyệt giải mã
// được tiêu đề.
const LIST_COLUMNS =
  'tasks.id, tasks.enc_title, tasks.status, tasks.classification, tasks.deadline, tasks.created_at, tasks.closed_at, tasks.has_feedback, tasks.rework_count';

/** mysql2 (execute) yêu cầu LIMIT, OFFSET truyền dạng chuỗi. */
const pagingParams = page => [String(TASK_PAGE_SIZE), String((page - 1) * TASK_PAGE_SIZE)];

/**
 * Nhiệm vụ của một Lãnh đạo: chỉ những việc DO NGƯỜI ĐÓ TẠO (R-ACL-02).
 * Lọc trạng thái kiểu (? IS NULL OR status = ?): truyền null là bỏ lọc. Câu SQL luôn cố định, không
 * phải ghép thêm "AND status = ..." tùy trường hợp, nên không có chỗ nào để chèn SQL.
 */
export async function listTasksForLeader({ leaderId, status, page }) {
  const whereClause = 'WHERE tasks.leader_id = ? AND (? IS NULL OR tasks.status = ?)';
  const filterParams = [leaderId, status, status];
  const [taskRows, [{ total }]] = await Promise.all([
    query(
      'SELECT ' +
        LIST_COLUMNS +
        ', tasks.leader_key_wrap AS key_wrap FROM tasks ' +
        whereClause +
        ' ORDER BY tasks.created_at DESC, tasks.id LIMIT ? OFFSET ?',
      [...filterParams, ...pagingParams(page)],
    ),
    query('SELECT COUNT(*) AS total FROM tasks ' + whereClause, filterParams),
  ]);
  return { taskRows, total: Number(total) };
}

/**
 * Nhiệm vụ của một Nhân viên: cùng điều kiện với canViewTask trong policy.js, viết lại bằng SQL
 * để database lọc giúp (không thể tải mọi nhiệm vụ lên rồi lọc bằng JavaScript):
 *   - JOIN task_members theo user_id: là thành viên;
 *   - classification <= cấp mật của người xem;
 *   - không lấy nhiệm vụ PENDING_CHAIN.
 */
export async function listTasksForStaff({ userId, clearance, status, page }) {
  const fromClause =
    'FROM tasks JOIN task_members ON task_members.task_id = tasks.id AND task_members.user_id = ? ' +
    "WHERE tasks.classification <= ? AND tasks.status <> 'PENDING_CHAIN' AND (? IS NULL OR tasks.status = ?)";
  const filterParams = [userId, clearance, status, status];
  const [taskRows, [{ total }]] = await Promise.all([
    query(
      'SELECT ' +
        LIST_COLUMNS +
        ', task_members.key_wrap AS key_wrap ' +
        fromClause +
        ' ORDER BY tasks.created_at DESC, tasks.id LIMIT ? OFFSET ?',
      [...filterParams, ...pagingParams(page)],
    ),
    query('SELECT COUNT(*) AS total ' + fromClause, filterParams),
  ]);
  return { taskRows, total: Number(total) };
}

// ---------- Dùng cho M02: chặn hạ cấp mật (M05-R12, R-ACL-04) ----------

/**
 * Nhiệm vụ CHƯA KẾT THÚC mà người này đang tham gia và có cấp mật CAO HƠN `level`.
 * Quản trị viên định hạ cấp mật một người xuống `level`: có kết quả thì phải từ chối (409).
 *
 * "Tham gia" gồm HAI trường hợp, nối bằng OR:
 *   - là thành viên (có dòng trong task_members), hoặc
 *   - là Lãnh đạo đã tạo nhiệm vụ (tasks.leader_id).
 * Vì sao tính cả Lãnh đạo: Lãnh đạo bị hạ từ Tuyệt mật xuống Mật mà vẫn giữ việc Tuyệt mật đang chạy
 * thì người cấp Mật đang điều hành việc Tuyệt mật, trái với R-ACL-02.
 *
 * "Chưa kết thúc" gồm cả PENDING_CHAIN: nhiệm vụ đó sắp được giao, cho hạ cấp mật lúc này thì vài
 * giây sau người cấp thấp đã ở trong nhiệm vụ cấp cao.
 *
 * LEFT JOIN thay cho JOIN: JOIN thường sẽ bỏ mất các nhiệm vụ người này tạo nhưng không là thành
 * viên (Lãnh đạo không bao giờ có dòng trong task_members).
 */
export async function findOpenTasksAbove(userId, level) {
  return query(
    `SELECT tasks.id, tasks.classification, tasks.status
     FROM tasks
     LEFT JOIN task_members ON task_members.task_id = tasks.id AND task_members.user_id = ?
     WHERE (tasks.leader_id = ? OR task_members.user_id IS NOT NULL)
       AND tasks.classification > ?
       AND tasks.status NOT IN ('COMPLETED', 'CANCELLED')
     ORDER BY tasks.created_at, tasks.id`,
    [userId, userId, level],
  );
}

// ---------- Dùng trong transaction của các hành động (GĐ5) ----------

/**
 * Khóa dòng nhiệm vụ tới hết transaction (SELECT ... FOR UPDATE) và trả về trạng thái MỚI NHẤT.
 * Vì sao phải đọc lại trong transaction dù đã đọc lúc kiểm quyền: giữa lúc kiểm và lúc ghi, một
 * request khác có thể đã đổi trạng thái (ví dụ bài vừa được nộp). Kiểm theo dữ liệu đã khóa thì
 * không ai chen vào giữa được.
 */
export async function lockTaskRow(connection, taskId) {
  // Phải đọc ĐỦ mọi cột applyChainEvent dùng. Thiếu form_hash thì lockedTask.form_hash là undefined,
  // không bao giờ bằng hash trên chain: mọi sự kiện Create đều bị từ chối HASH_MISMATCH (lỗi này
  // chỉ lộ ra khi chạy test với MySQL thật).
  const [taskRows] = await connection.execute(
    'SELECT id, status, chain_task_id, form_hash FROM tasks WHERE id = ? FOR UPDATE',
    [taskId],
  );
  return taskRows[0] || null;
}

/**
 * Lưu một phản hồi "không thực hiện được" (T3). tx_hash để trống: sẽ được điền khi blockchain xác
 * nhận giao dịch reportCannotDo (GĐ6).
 */
export async function insertFeedback({ taskId, userId, encReason, reasonHash }) {
  const result = await query(
    'INSERT INTO task_feedbacks (task_id, user_id, enc_reason, reason_hash) VALUES (?, ?, ?, ?)',
    [taskId, userId, JSON.stringify(encReason), reasonHash],
  );
  return result.insertId;
}

// ---------- Cập nhật sau khi blockchain xác nhận (GĐ6, applyChainEvent) ----------
//
// Mỗi kiểu thay đổi là MỘT hàm riêng với câu SQL cố định, thay vì một hàm "sửa cột bất kỳ" ghép câu
// SQL theo tham số: ghép SQL động dễ sinh lỗi và khó kiểm tra (M05-R13). Mọi hàm chạy trong
// transaction của applyChainEvent nên đều nhận `connection`.

/** T1: nhiệm vụ đã lên chain. Lưu số nhiệm vụ do contract cấp và chuyển sang ASSIGNED. */
export async function markTaskAssigned(connection, { taskId, chainTaskId }) {
  await connection.execute("UPDATE tasks SET status = 'ASSIGNED', chain_task_id = ? WHERE id = ?", [
    chainTaskId,
    taskId,
  ]);
}

/** T2, T4: chỉ đổi trạng thái. */
export async function updateTaskStatus(connection, { taskId, status }) {
  await connection.execute('UPDATE tasks SET status = ? WHERE id = ?', [status, taskId]);
}

/** T3: bật cờ "Có phản hồi". Trạng thái giữ nguyên (BR-04). */
export async function markTaskHasFeedback(connection, taskId) {
  await connection.execute('UPDATE tasks SET has_feedback = TRUE WHERE id = ?', [taskId]);
}

/** T5: quay về IN_PROGRESS và tăng số lần làm lại. Cộng ngay trong SQL (rework_count + 1), không đọc ra rồi ghi vào. */
export async function markTaskReworked(connection, taskId) {
  await connection.execute(
    "UPDATE tasks SET status = 'IN_PROGRESS', rework_count = rework_count + 1 WHERE id = ?",
    [taskId],
  );
}

/** T6, T7: kết thúc nhiệm vụ, lưu dấu vân tay chat và thời điểm kết thúc. */
export async function closeTask(connection, { taskId, status, chatDigest, chatCount }) {
  await connection.execute(
    'UPDATE tasks SET status = ?, chat_digest = ?, chat_count = ?, closed_at = UTC_TIMESTAMP(3) WHERE id = ?',
    [status, chatDigest, chatCount, taskId],
  );
}

/** Đánh dấu phản hồi khớp reasonHash là đã lên chain (điền tx_hash). */
export async function markFeedbackConfirmed(connection, { taskId, reasonHash, txHash }) {
  await connection.execute(
    'UPDATE task_feedbacks SET tx_hash = ? WHERE task_id = ? AND reason_hash = ? AND tx_hash IS NULL',
    [txHash, taskId, reasonHash],
  );
}

// ---------- Kho lưu trữ của Lãnh đạo (M05-R08, BR-07) ----------

/**
 * Nhiệm vụ ĐÃ KẾT THÚC (Hoàn thành hoặc Đã hủy) của một Lãnh đạo, mới kết thúc trước.
 * Lọc theo tháng bằng khoảng [monthStart, monthEnd): từ 0 giờ ngày 1 tháng này tới TRƯỚC 0 giờ ngày 1
 * tháng sau. Dùng khoảng thay vì MONTH(closed_at) = ?: so sánh thẳng trên cột thì MySQL dùng được
 * chỉ mục, còn bọc cột trong hàm MONTH() thì phải quét từng dòng.
 * Truyền null cho status hay monthStart, monthEnd là bỏ lọc (cùng kiểu ? IS NULL OR như danh sách).
 */
export async function listArchivedTasks({ leaderId, status, monthStart, monthEnd, page }) {
  const whereClause =
    "WHERE leader_id = ? AND status IN ('COMPLETED', 'CANCELLED') AND (? IS NULL OR status = ?) " +
    'AND (? IS NULL OR closed_at >= ?) AND (? IS NULL OR closed_at < ?)';
  const filterParams = [leaderId, status, status, monthStart, monthStart, monthEnd, monthEnd];
  const [taskRows, [{ total }]] = await Promise.all([
    query(
      'SELECT id, enc_title, status, classification, rework_count, chat_digest, chat_count, closed_at, leader_key_wrap FROM tasks ' +
        whereClause +
        ' ORDER BY closed_at DESC, id LIMIT ? OFFSET ?',
      [...filterParams, ...pagingParams(page)],
    ),
    query('SELECT COUNT(*) AS total FROM tasks ' + whereClause, filterParams),
  ]);
  return { taskRows, total: Number(total) };
}

// ---------- Job báo quá hạn (GĐ9, M05-R11, BR-03) ----------

/**
 * Nhiệm vụ ĐANG CHẠY đã quá hạn chót mà chưa được báo.
 *   - Chỉ ASSIGNED, IN_PROGRESS, SUBMITTED: nhiệm vụ đã kết thúc thì quá hạn không còn ý nghĩa;
 *     PENDING_CHAIN thì chưa được giao chính thức, chưa ai nhận việc mà báo.
 *   - deadline < hiện tại theo giờ UTC của DATABASE (UTC_TIMESTAMP), không lấy giờ máy chạy Node:
 *     mọi so sánh thời gian cùng một đồng hồ thì không lệch.
 *     Vì sao UTC_TIMESTAMP mà không CURRENT_TIMESTAMP: Node ghi deadline theo giờ UTC (pool.js đặt
 *     timezone 'Z'), còn CURRENT_TIMESTAMP theo múi giờ của MySQL. MySQL trong Docker chạy UTC nên hai
 *     cái trùng nhau, nhưng MySQL cài thẳng trên máy giờ Việt Nam (+7) thì lệch 7 tiếng: nhiệm vụ bị
 *     báo quá hạn sớm 7 tiếng. Cùng cách M02 đã làm ở sessions.js.
 * Chỉ mục idx_tasks_status_deadline (status, deadline) trong 01_schema.sql được tạo cho đúng câu này.
 */
export async function findOverdueTasks() {
  return query(
    `SELECT id FROM tasks
     WHERE status IN ('ASSIGNED', 'IN_PROGRESS', 'SUBMITTED')
       AND deadline < UTC_TIMESTAMP(3)
       AND overdue_notified = FALSE`,
  );
}

/**
 * "Giành quyền" báo quá hạn cho một nhiệm vụ: chỉ đặt cờ khi cờ đang là FALSE, và trả true nếu CHÍNH
 * lần gọi này đã đặt được (affectedRows = 1).
 * Vì sao làm vậy: nếu hai lần chạy job chồng lên nhau, hoặc có 2 server cùng chạy job, cả hai cùng thấy
 * nhiệm vụ "chưa báo". Câu UPDATE có điều kiện là một thao tác NGUYÊN TỬ trong MySQL: chỉ một bên đổi
 * được FALSE thành TRUE, bên kia nhận affectedRows = 0 và bỏ qua. Không ai bị báo hai lần.
 * Cùng ý tưởng với chống dùng lại mã TOTP ở M02 (UPDATE có điều kiện trên totp_last_step).
 */
export async function claimOverdueNotification(taskId) {
  const result = await query(
    'UPDATE tasks SET overdue_notified = TRUE WHERE id = ? AND overdue_notified = FALSE',
    [taskId],
  );
  return result.affectedRows === 1;
}

// ---------- Phòng chat (M08 GĐ4) ----------

/**
 * Những người trong phòng chat của nhiệm vụ: Lãnh đạo tạo nhiệm vụ và các thành viên, kèm tên hiển
 * thị. Trả về cho room.joined để giao diện hiện tên người gửi. Chỉ id và tên, không có dữ liệu khác.
 */
export function findTaskParticipants(taskId) {
  return query(
    `SELECT users.id, users.display_name AS name FROM users
     WHERE users.id = (SELECT leader_id FROM tasks WHERE id = ?)
        OR users.id IN (SELECT user_id FROM task_members WHERE task_id = ?)`,
    [taskId, taskId],
  );
}

/**
 * Hash lý do của mọi phản hồi một người đã gửi cho nhiệm vụ (M04 confirm-tx dùng làm giá trị kỳ vọng).
 * Lấy CẢ phản hồi đã xác nhận: listener có thể đã áp dụng giao dịch trước khi trình duyệt báo về,
 * khi đó vẫn phải nhận ra giao dịch là hợp lệ (rồi applyChainEvent trả DUPLICATE).
 */
export async function findFeedbackReasonHashes(taskId, userId) {
  const feedbackRows = await query(
    'SELECT reason_hash FROM task_feedbacks WHERE task_id = ? AND user_id = ?',
    [taskId, userId],
  );
  return feedbackRows.map(feedbackRow => feedbackRow.reason_hash);
}

// ---------- M04 listener và reconcile: tìm nhiệm vụ trong database từ một sự kiện trên chain ----------

/**
 * Nhiệm vụ có formHash này, kèm ví của Lãnh đạo. Sự kiện Create chưa có số nhiệm vụ nào trong
 * database để tra, nên phải tìm theo formHash: hash này tính từ bản mã có iv ngẫu nhiên nên coi như
 * duy nhất. Lấy cả nhiệm vụ đã ASSIGNED: confirm-tx có thể đã áp dụng trước, khi đó applyChainEvent
 * trả DUPLICATE chứ không báo lỗi.
 */
export async function findTaskByFormHash(formHash) {
  const taskRows = await query(
    'SELECT tasks.*, users.wallet_address AS leader_wallet FROM tasks JOIN users ON users.id = tasks.leader_id WHERE tasks.form_hash = ? ORDER BY tasks.created_at LIMIT 1',
    [formHash],
  );
  return taskRows[0] || null;
}

/** Nhiệm vụ theo số chain đã cấp (sau Create). */
export async function findTaskByChainTaskId(chainTaskId) {
  const taskRows = await query('SELECT * FROM tasks WHERE chain_task_id = ?', [chainTaskId]);
  return taskRows[0] || null;
}

/** Mọi nhiệm vụ đã có số trên chain, kèm các cột reconcile so với chain. */
export async function listTasksOnChain() {
  return query(
    'SELECT id, chain_task_id, form_hash, status, rework_count, has_feedback FROM tasks WHERE chain_task_id IS NOT NULL ORDER BY chain_task_id',
  );
}

/**
 * Reconcile (M04-R07) ghi đè trạng thái theo chain khi database bị lệch. KHÔNG dùng cho luồng bình
 * thường: luồng bình thường chỉ đổi trạng thái qua applyChainEvent.
 */
export async function overwriteTaskChainState(taskId, { status, reworkCount, hasFeedback }) {
  await query('UPDATE tasks SET status = ?, rework_count = ?, has_feedback = ? WHERE id = ?', [
    status,
    reworkCount,
    hasFeedback,
    taskId,
  ]);
}

// ---------- M04-R08: dọn nhiệm vụ PENDING_CHAIN quá 15 phút ----------

/** Id các nhiệm vụ đã tạo quá `minutes` phút mà vẫn chưa được blockchain xác nhận. */
export async function findStalePendingTaskIds(minutes) {
  const taskRows = await query(
    "SELECT id FROM tasks WHERE status = 'PENDING_CHAIN' AND created_at < UTC_TIMESTAMP(3) - INTERVAL ? MINUTE",
    [minutes],
  );
  return taskRows.map(taskRow => taskRow.id);
}

/**
 * Khóa nhiệm vụ (FOR UPDATE) nếu nó VẪN còn PENDING_CHAIN và quá hạn, trong transaction của job.
 * Kiểm lại điều kiện sau khi khóa: giữa lúc tìm và lúc khóa, giao dịch Create có thể vừa được xác nhận.
 * applyChainEvent cũng khóa đúng dòng này, nên job và việc xác nhận không bao giờ chạy xen nhau.
 */
export async function lockStalePendingTask(connection, { taskId, minutes }) {
  const [taskRows] = await connection.execute(
    "SELECT id FROM tasks WHERE id = ? AND status = 'PENDING_CHAIN' AND created_at < UTC_TIMESTAMP(3) - INTERVAL ? MINUTE FOR UPDATE",
    [taskId, minutes],
  );
  return taskRows.length === 1;
}

/** Tên file trên đĩa của mọi file đính kèm thuộc nhiệm vụ (form giao). */
export async function findTaskAttachmentStorageKeys(connection, taskId) {
  const [attachmentRows] = await connection.execute('SELECT storage_key FROM attachments WHERE task_id = ?', [
    taskId,
  ]);
  return attachmentRows.map(attachmentRow => attachmentRow.storage_key);
}

/** Xóa nhiệm vụ; task_members, attachments... tự xóa theo nhờ ON DELETE CASCADE. */
export async function deleteTask(connection, taskId) {
  await connection.execute('DELETE FROM tasks WHERE id = ?', [taskId]);
}
