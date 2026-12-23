// Truy vấn bảng tasks và task_members (gói M05-R01).
//
// Vì sao tách SQL ra khỏi route (GĐ1 viết SQL thẳng trong route):
//   - Route chỉ còn lo "luồng nghiệp vụ" (kiểm tra gì, theo thứ tự nào), đọc dễ hơn.
//   - Mọi câu SQL của một bảng nằm một chỗ: muốn kiểm tra "có câu nào ghép chuỗi không" (M05-R13)
//     hay đổi tên cột thì chỉ sửa ở đây.
//   - Các gói khác (M08 chat, job quá hạn) cần đọc nhiệm vụ thì gọi hàm ở đây, không tự viết SQL lại.
//
// Quy tắc: CHỈ dùng dấu ? để truyền dữ liệu. Không bao giờ ghép giá trị người dùng vào câu SQL.
//
// Hàm có tham số `connection`: phải chạy TRONG một transaction (withTransaction ở pool.js truyền
// connection vào). Mọi lệnh trong cùng transaction phải đi qua CÙNG một connection; dùng query()
// bình thường thì lệnh đó chạy trên connection khác, nằm ngoài transaction, không được rollback.
import { INITIAL_TASK_STATUS } from '@taskledger/shared';
import { query } from './db.js';

/**
 * Thêm một nhiệm vụ mới, trạng thái INITIAL_TASK_STATUS (ASSIGNED) ngay (T1). Bản phi tập trung cũ phải chờ blockchain xác
 * nhận (PENDING_CHAIN); bản tập trung thì database chính là nơi ghi sự thật, ghi xong là đã giao.
 */
export async function insertTask(connection, task) {
  await connection.execute(
    `INSERT INTO tasks (id, leader_id, submitter_id, classification, enc_title, enc_description,
                        form_hash, leader_key_wrap, deadline, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
      INITIAL_TASK_STATUS, // lấy từ máy trạng thái chung, không gõ tay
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

/** Các phản hồi "không thực hiện được" (T3), cũ trước mới sau. Lý do vẫn là bản mã. */
export async function findTaskFeedbacks(taskId) {
  return query(
    'SELECT id, user_id, enc_reason, reason_hash, created_at FROM task_feedbacks WHERE task_id = ? ORDER BY created_at, id',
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
 *   - classification <= cấp mật của người xem.
 */
export async function listTasksForStaff({ userId, clearance, status, page }) {
  const fromClause =
    'FROM tasks JOIN task_members ON task_members.task_id = tasks.id AND task_members.user_id = ? ' +
    'WHERE tasks.classification <= ? AND (? IS NULL OR tasks.status = ?)';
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

// ---------- Tổng quan và lịch hạn chót (giao diện 2.0, SC06B) ----------

/**
 * Phạm vi nhiệm vụ một người được thấy, CÙNG điều kiện với hai hàm danh sách ở trên (R-ACL-02):
 *   - scope.leaderId: Lãnh đạo, chỉ việc mình tạo; khóa để giải tiêu đề là leader_key_wrap;
 *   - scope.userId + scope.clearance: Nhân viên, là thành viên và đủ cấp mật; khóa là của chính họ.
 * Viết một chỗ dùng chung cho cả đếm lẫn lịch, để hai màn không bao giờ lệch quyền với nhau.
 */
function scopeSql(scope) {
  if (scope.leaderId) {
    return {
      fromClause: 'FROM tasks WHERE tasks.leader_id = ?',
      params: [scope.leaderId],
      keyWrapColumn: 'tasks.leader_key_wrap',
    };
  }
  return {
    fromClause:
      'FROM tasks JOIN task_members ON task_members.task_id = tasks.id AND task_members.user_id = ? ' +
      'WHERE tasks.classification <= ?',
    params: [scope.userId, scope.clearance],
    keyWrapColumn: 'task_members.key_wrap',
  };
}

/**
 * Đếm nhiệm vụ theo (trạng thái, cấp mật), kèm số quá hạn và số hoàn thành đúng hạn trong mỗi nhóm.
 * Chỉ đọc các cột KHÔNG mã hóa (status, classification, deadline, closed_at): server đếm được mà không
 * cần đọc nội dung nhiệm vụ. Quá hạn so với UTC_TIMESTAMP của database, như findOverdueTasks bên dưới.
 */
export function countTasksByGroup(scope) {
  const { fromClause, params } = scopeSql(scope);
  return query(
    'SELECT tasks.status, tasks.classification, COUNT(*) AS total, ' +
      "SUM(tasks.status NOT IN ('COMPLETED', 'CANCELLED') AND tasks.deadline < UTC_TIMESTAMP(3)) AS overdue, " +
      "SUM(tasks.status = 'COMPLETED' AND tasks.closed_at <= tasks.deadline) AS on_time " +
      fromClause +
      ' GROUP BY tasks.status, tasks.classification',
    params,
  );
}

/** Lịch hạn chót: tối đa 200 việc, đủ cho một tháng; nhiều hơn thì người dùng thu hẹp khoảng ngày. */
export const DEADLINE_LIST_LIMIT = 200;

/**
 * Nhiệm vụ CHƯA KẾT THÚC có hạn chót trong [from, to). Việc đã kết thúc không cần lên lịch, và Nhân
 * viên cũng không còn được xem cấp mật, hạn chót của việc đã kết thúc (BR-07).
 */
export function listOpenTasksByDeadline(scope, { from, to }) {
  const { fromClause, params, keyWrapColumn } = scopeSql(scope);
  return query(
    'SELECT ' +
      LIST_COLUMNS +
      ', ' +
      keyWrapColumn +
      ' AS key_wrap ' +
      fromClause +
      " AND tasks.status NOT IN ('COMPLETED', 'CANCELLED') AND tasks.deadline >= ? AND tasks.deadline < ?" +
      ' ORDER BY tasks.deadline, tasks.id LIMIT ?',
    [...params, from, to, String(DEADLINE_LIST_LIMIT)],
  );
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
  const [taskRows] = await connection.execute('SELECT id, status FROM tasks WHERE id = ? FOR UPDATE', [
    taskId,
  ]);
  return taskRows[0] || null;
}

/** Lưu một phản hồi "không thực hiện được" (T3), trong transaction của runTaskAction. */
export async function insertFeedback(connection, { taskId, userId, encReason, reasonHash }) {
  const [result] = await connection.execute(
    'INSERT INTO task_feedbacks (task_id, user_id, enc_reason, reason_hash) VALUES (?, ?, ?, ?)',
    [taskId, userId, JSON.stringify(encReason), reasonHash],
  );
  return result.insertId;
}

// ---------- Đổi trạng thái (chỉ application/taskActionRunner.js gọi) ----------
//
// Mỗi kiểu thay đổi là MỘT hàm riêng với câu SQL cố định, thay vì một hàm "sửa cột bất kỳ" ghép câu
// SQL theo tham số: ghép SQL động dễ sinh lỗi và khó kiểm tra (M05-R13). Mọi hàm chạy trong
// transaction của runTaskAction nên đều nhận `connection`.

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
 *   - Chỉ ASSIGNED, IN_PROGRESS, SUBMITTED: nhiệm vụ đã kết thúc thì quá hạn không còn ý nghĩa.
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
