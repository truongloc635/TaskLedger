// Use case của nhiệm vụ (gói M05): tạo, xem danh sách, xem chi tiết, bài nộp, nhật ký, kho lưu trữ và
// các hành động T2 đến T7. Trước GĐ1c toàn bộ luồng này nằm trong route express (routes/tasks.js,
// routes/taskActions.js, routes/archive.js); giờ route chỉ còn đọc request, gọi hàm ở đây, trả JSON.
//
// Điều cốt lõi không đổi: server KHÔNG BAO GIỜ thấy nội dung thật. Tiêu đề, mô tả, lý do, bài nộp đến
// đây đã là bản mã; server chỉ tự tính hash từ chính bản mã nó lưu để ghi nhật ký.
import { randomUUID } from 'node:crypto';
import {
  ROLE,
  INITIAL_TASK_STATUS,
  computeFormHash,
  computeReasonHash,
  computeSubmissionHash,
} from '@taskledger/shared';
import { appError, ERROR_KIND } from '../../platform/errors.js';
import { canViewSubmissions } from '../domain/policy.js';
import { assertCanCreateTask, assertEligibleMember } from '../domain/taskRules.js';
import { signingKeyAt } from '../domain/signingKeys.js';

const invalidAttachment = () =>
  appError(ERROR_KIND.INVALID, 'INVALID_ATTACHMENT', 'File đính kèm không hợp lệ hoặc đã được dùng.');

/**
 * @param {object} deps
 * @param {import('./port/ports.js').TaskRepository} deps.tasks
 * @param {object} deps.submissions   SubmissionRepository
 * @param {object} deps.attachments   AttachmentRepository
 * @param {import('./port/ports.js').TaskEventRepository} deps.taskEvents
 * @param {import('./port/ports.js').UserDirectory} deps.directory
 * @param {import('./port/ports.js').AccessLog} deps.accessLog
 * @param {import('./port/ports.js').Realtime} deps.realtime
 * @param {import('./port/ports.js').Transaction} deps.transaction
 * @param {object} deps.access        từ makeTaskAccess
 * @param {object} deps.runner        từ makeTaskActionRunner
 * @param {Function} deps.issueEventReceipt
 * @param {() => number} [deps.nowSeconds]  giờ hiện tại tính bằng giây (test thay được)
 */
export function makeTaskService(deps) {
  const { tasks, submissions, attachments, taskEvents, directory, accessLog, realtime, transaction } = deps;
  const { access, runner, issueEventReceipt } = deps;
  const nowSeconds = deps.nowSeconds ?? (() => Math.floor(Date.now() / 1000));

  // ---------- T1: Lãnh đạo tạo nhiệm vụ (M05-R04) ----------

  /**
   * @param {object} leader     người gọi, lấy từ PHIÊN đăng nhập: không ai mạo danh được
   * @param {object} taskInput  body đã qua createTaskSchema
   * @returns {Promise<{ id, status, formHash, receipt }>}
   */
  async function createTask(leader, taskInput) {
    // Bước 1: điều kiện phụ thuộc người gọi và thời điểm hiện tại (luật ở domain).
    assertCanCreateTask(taskInput, leader, nowSeconds());

    // Bước 2: kiểm TỪNG thành viên với phần identity. Thành viên thứ 3 sai thì dừng ở đây, CHƯA ghi gì.
    for (const [index, member] of taskInput.members.entries()) {
      const candidate = await directory.findTaskMemberCandidate(member.userId);
      assertEligibleMember(candidate, index + 1, taskInput.classification);
    }

    // Bước 3: ghi vào database trong MỘT transaction. Tạo một nhiệm vụ là ghi vào 4 bảng (tasks,
    // task_members, attachments, task_events): hoặc TẤT CẢ được ghi, hoặc KHÔNG GÌ được ghi.
    let formHash;
    let createEvent; // dòng nhật ký 'create' vừa ghi, để ký biên nhận sau khi COMMIT (A GĐ7)
    try {
      formHash = await transaction(async connection => {
        // 3a. Khóa và kiểm tra file đính kèm: phải của chính Lãnh đạo và chưa thuộc nhiệm vụ nào.
        const attachmentHashes = [];
        for (const attachmentId of taskInput.attachmentIds) {
          const attachment = await attachments.lockUnusedTaskFormAttachment(connection, {
            attachmentId,
            ownerId: leader.id,
          });
          if (!attachment) throw invalidAttachment(); // ném lỗi trong transaction -> rollback
          attachmentHashes.push(attachment.sha256);
        }

        // 3b. Tự tính formHash (mục 8). Vì sao server tự tính, không nhận hash từ trình duyệt:
        // nếu nhận, kẻ gian gửi hash của nội dung A kèm bản mã của nội dung B; nhật ký ghi hash A,
        // database lưu B, và không ai phát hiện.
        const computedFormHash = await computeFormHash({
          encTitle: taskInput.encTitle,
          encDescription: taskInput.encDescription,
          attachmentHashes,
          classification: taskInput.classification,
          deadlineSeconds: taskInput.deadline,
          memberIds: taskInput.members.map(member => member.userId),
          submitterId: taskInput.submitterId,
        });

        // 3c. Lãnh đạo phải đã ký ĐÚNG formHash server vừa tính (A GĐ6). Sai thì rollback.
        const verifiedSignature = await runner.verifyActionSignature({
          actorId: leader.id,
          taskId: taskInput.id,
          action: 'create',
          dataHash: computedFormHash,
          signature: taskInput.signature,
        });

        // 3d. Ghi nhiệm vụ, thành viên, rồi gắn file vào nhiệm vụ.
        await tasks.insertTask(connection, {
          id: taskInput.id,
          leaderId: leader.id,
          submitterId: taskInput.submitterId,
          classification: taskInput.classification,
          encTitle: taskInput.encTitle,
          encDescription: taskInput.encDescription,
          formHash: computedFormHash,
          leaderKeyWrap: taskInput.leaderKeyWrap,
          deadline: new Date(taskInput.deadline * 1000), // giây -> mili giây cho đối tượng Date
        });
        for (const member of taskInput.members) {
          await tasks.insertTaskMember(connection, {
            taskId: taskInput.id,
            userId: member.userId,
            keyWrap: member.keyWrap,
          });
        }
        for (const attachmentId of taskInput.attachmentIds) {
          await attachments.attachToTask(connection, { attachmentId, taskId: taskInput.id });
        }

        // 3e. Dòng nhật ký đầu tiên của nhiệm vụ (T1), kèm formHash và chữ ký của Lãnh đạo.
        createEvent = await taskEvents.insertTaskEvent(connection, {
          taskId: taskInput.id,
          action: 'create',
          actorId: leader.id,
          dataHash: computedFormHash,
          signature: verifiedSignature,
        });
        return computedFormHash;
      });
    } catch (error) {
      // id do trình duyệt sinh nên có thể trùng (gửi lại 2 lần, hoặc cố ý đoán id của nhiệm vụ khác).
      // Khóa chính của bảng tasks chặn lại; báo xung đột thay vì lỗi 500 khó hiểu.
      if (error.code === 'ER_DUP_ENTRY') {
        throw appError(ERROR_KIND.CONFLICT, 'TASK_ID_TAKEN', 'Mã nhiệm vụ đã tồn tại.');
      }
      throw error;
    }

    // Bước 4: báo các thành viên có việc mới (SAU khi đã COMMIT), rồi ký biên nhận.
    await runner.notifyParticipantsSafely(taskInput.id, 'create', INITIAL_TASK_STATUS);
    const receipt = await issueEventReceipt(createEvent, {
      taskId: taskInput.id,
      action: 'create',
      actorId: leader.id,
      dataHash: formHash,
    });
    return { id: taskInput.id, status: INITIAL_TASK_STATUS, formHash, receipt };
  }

  // ---------- Xem ----------

  /**
   * Danh sách nhiệm vụ (M05-R05). Lọc quyền bằng SQL ngay trong database: Lãnh đạo chỉ lấy việc mình
   * tạo, Nhân viên chỉ lấy việc mình là thành viên và đủ cấp mật. Không tải hết rồi mới lọc.
   */
  function listTasks(viewer, { status, page }) {
    return viewer.role === ROLE.LEADER
      ? tasks.listTasksForLeader({ leaderId: viewer.id, status, page })
      : tasks.listTasksForStaff({ userId: viewer.id, clearance: viewer.clearance, status, page });
  }

  /** Phạm vi nhiệm vụ của người xem, cùng luật với listTasks (Lãnh đạo: việc mình tạo; Nhân viên: việc mình tham gia). */
  const scopeOf = viewer =>
    viewer.role === ROLE.LEADER
      ? { leaderId: viewer.id }
      : { userId: viewer.id, clearance: viewer.clearance };

  /**
   * Số liệu cho trang Tổng quan (SC06B). Gộp các nhóm (trạng thái, cấp mật) database trả về thành:
   *   byStatus: số việc theo từng trạng thái;
   *   byClassification: số việc ĐANG MỞ theo cấp mật (việc đã kết thúc thì Nhân viên không còn được
   *     biết cấp mật, BR-07, nên không đếm cho ai cả cho thống nhất);
   *   overdue: việc chưa kết thúc mà quá hạn;
   *   completed, completedOnTime: chỉ trả cho Lãnh đạo (tỉ lệ đúng hạn là việc của người giao; Nhân
   *     viên không được xem hạn chót của việc đã kết thúc).
   */
  async function getTaskStats(viewer) {
    const groupRows = await tasks.countTasksByGroup(scopeOf(viewer));
    const stats = {
      total: 0,
      byStatus: { ASSIGNED: 0, IN_PROGRESS: 0, SUBMITTED: 0, COMPLETED: 0, CANCELLED: 0 },
      byClassification: { 1: 0, 2: 0, 3: 0 },
      overdue: 0,
    };
    let completedOnTime = 0;
    for (const groupRow of groupRows) {
      const groupTotal = Number(groupRow.total);
      stats.total += groupTotal;
      stats.byStatus[groupRow.status] += groupTotal;
      const isOpen = groupRow.status !== 'COMPLETED' && groupRow.status !== 'CANCELLED';
      if (isOpen) stats.byClassification[groupRow.classification] += groupTotal;
      stats.overdue += Number(groupRow.overdue ?? 0);
      completedOnTime += Number(groupRow.on_time ?? 0);
    }
    if (viewer.role === ROLE.LEADER) {
      stats.completed = stats.byStatus.COMPLETED;
      stats.completedOnTime = completedOnTime;
    }
    return stats;
  }

  /** Lịch hạn chót: việc chưa kết thúc có hạn chót trong [from, to). */
  function listDeadlines(viewer, { from, to }) {
    return tasks.listOpenTasksByDeadline(scopeOf(viewer), { from, to });
  }

  /**
   * Chi tiết một nhiệm vụ (M05-R06). Ghi nhật ký TASK_OPENED TRƯỚC khi trả dữ liệu: ghi lỗi thì cả
   * yêu cầu lỗi, nên không ai đọc được nhiệm vụ mật mà không để lại dấu vết.
   * Trả phần dữ liệu; present quyết định chỉ đưa bản tóm tắt hay bản đầy đủ (seesOnlyClosedSummary).
   */
  async function openTask(viewer, taskId, client) {
    const task = await access.loadVisibleTask(viewer, taskId);
    const keyWrap = await access.findCallerKeyWrap(viewer, task);
    await accessLog.recordAccess(
      'TASK_OPENED',
      { userId: viewer.id, username: viewer.username, targetId: task.id },
      client,
    );
    return { task, keyWrap };
  }

  /** Phần chỉ bản đầy đủ mới có: phản hồi, file của form giao, khóa công khai của Lãnh đạo. */
  async function loadTaskDetails(task) {
    const feedbackRows = await tasks.findTaskFeedbacks(task.id);
    const attachmentRows = await attachments.findTaskAttachments(task.id); // file của form giao (GĐ8)
    // Người nộp cần khóa công khai của Lãnh đạo để mã hóa bài nộp cho riêng Lãnh đạo (ECIES).
    const leaderKeys = await directory.findKeys(task.leader_id);
    return { feedbackRows, attachmentRows, leaderPublicKey: leaderKeys?.public_key ?? null };
  }

  /**
   * Mọi phiên bản bài nộp (M05-R08). Thành viên (kể cả Người nộp) cũng nhận "không tìm thấy" như người
   * ngoài: số phiên bản và thời điểm nộp chỉ dành cho Lãnh đạo.
   */
  async function listSubmissions(viewer, taskId, client) {
    const task = await access.loadVisibleTask(viewer, taskId);
    if (!canViewSubmissions(viewer, task)) {
      throw appError(ERROR_KIND.NOT_FOUND, 'NOT_FOUND', 'Không tìm thấy.');
    }
    // Mở bài nộp là thao tác nhạy cảm, phải để lại dấu vết ai mở, lúc nào (giống TASK_OPENED).
    await accessLog.recordAccess(
      'SUBMISSION_OPENED',
      { userId: viewer.id, username: viewer.username, targetId: task.id },
      client,
    );
    const items = [];
    for (const submissionRow of await submissions.findSubmissions(task.id)) {
      items.push({
        submissionRow,
        attachmentRows: await attachments.findSubmissionAttachments(submissionRow.id),
      });
    }
    return items;
  }

  /** Nhật ký hành động (US-21): ai xem được nhiệm vụ thì xem được nhật ký. Không có nội dung mật nào. */
  async function listHistory(viewer, taskId) {
    const task = await access.loadVisibleTask(viewer, taskId);
    const eventRows = await taskEvents.listTaskEvents(task.id);

    // Tên và khóa ký của người làm thuộc phần identity: hỏi danh bạ MỘT lần cho cả danh sách (không hỏi
    // từng dòng), rồi gắn vào từng dòng. Khóa ký là khóa CÒN HIỆU LỰC lúc ghi dòng đó (A GĐ10).
    const actorIds = eventRows.map(eventRow => eventRow.actor_id);
    const namesById = await directory.findDisplayNames(actorIds);
    const keyHistoryById = await directory.findSigningKeyHistory(actorIds);
    return eventRows.map(eventRow => ({
      ...eventRow,
      actor_name: namesById.get(eventRow.actor_id) ?? null, // null nếu tài khoản đã bị xóa
      actor_signing_public_key: signingKeyAt(keyHistoryById.get(eventRow.actor_id), eventRow.created_at),
    }));
  }

  /** Kho lưu trữ của Lãnh đạo (M05-R08, BR-07). leaderId lấy từ phiên: mỗi người chỉ thấy kho của mình. */
  function listArchive(leader, { status, monthStart, monthEnd, page }) {
    return tasks.listArchivedTasks({ leaderId: leader.id, status, monthStart, monthEnd, page });
  }

  // ---------- Hành động T2 đến T7 ----------
  // Cùng một khuôn 3 bước, present gọi theo đúng thứ tự:
  //   1. loadTaskForAction: xem được (404), đúng vai (403), đúng trạng thái (409).
  //   2. present kiểm body bằng zod (400). Kiểm SAU bước 1: người ngoài gửi body sai vẫn chỉ nhận 404,
  //      không đoán được nhiệm vụ có tồn tại hay không.
  //   3. gọi hàm hành động với `task` đã qua bước 1; hàm chạy runTaskAction (một transaction).

  /** T2 Người nộp nhận việc. Không kèm dữ liệu nên dataHash là 32 byte 0. */
  async function accept(user, task, { signature }) {
    return runner.runTaskAction({ user, task, action: 'accept', signature });
  }

  /**
   * T3 báo "không thực hiện được". Không đổi trạng thái (BR-04). Lý do mã hóa bằng KHÓA NHIỆM VỤ nên
   * Lãnh đạo và các thành viên đều đọc được; server tự tính hash từ bản mã nó lưu.
   */
  async function feedback(user, task, { encReason, signature }) {
    return runner.runTaskAction({
      user,
      task,
      action: 'feedback',
      signature,
      saveActionData: async connection => {
        const reasonHash = await computeReasonHash(encReason);
        const feedbackId = await tasks.insertFeedback(connection, {
          taskId: task.id,
          userId: user.id,
          encReason,
          reasonHash,
        });
        return { dataHash: reasonHash, feedbackId };
      },
    });
  }

  /** T4 nộp bài. Mỗi lần nộp là một phiên bản MỚI (BR-05). */
  async function submit(submitter, task, submissionInput) {
    return runner.runTaskAction({
      user: submitter,
      task,
      action: 'submit',
      signature: submissionInput.signature,
      saveActionData: async connection => {
        // File đính kèm: phải của chính Người nộp, đúng loại SUBMISSION, chưa thuộc bài nộp nào.
        const attachmentHashes = [];
        for (const attachmentId of submissionInput.attachmentIds) {
          const attachment = await attachments.lockUnusedSubmissionAttachment(connection, {
            attachmentId,
            ownerId: submitter.id,
          });
          if (!attachment) throw invalidAttachment(); // rollback: không có bài nộp nửa vời
          attachmentHashes.push(attachment.sha256);
        }

        // Số phiên bản do SERVER đếm (sau khi đã khóa dòng nhiệm vụ), không nhận từ trình duyệt: nếu
        // nhận, người nộp có thể gửi "version: 1" để đè lên bài cũ, hay nhảy cóc lên 99.
        const version = await submissions.findNextSubmissionVersion(connection, task.id);
        const submissionId = randomUUID();
        const submissionHash = await computeSubmissionHash({
          taskId: task.id,
          version,
          encContent: submissionInput.encContent,
          attachmentHashes,
        });
        await submissions.insertSubmission(connection, {
          id: submissionId,
          taskId: task.id,
          version,
          submitterId: submitter.id,
          encContent: submissionInput.encContent,
          contentHash: submissionHash,
        });
        for (const attachmentId of submissionInput.attachmentIds) {
          await attachments.attachToSubmission(connection, { attachmentId, submissionId });
        }
        return { dataHash: submissionHash, submissionId, version };
      },
    });
  }

  /** T5 yêu cầu làm lại. Lý do trình duyệt đăng vào chat; server chỉ ghi hash của lý do vào nhật ký. */
  async function rework(user, task, { encReason, signature }) {
    const reasonHash = await computeReasonHash(encReason);
    const result = await runner.runTaskAction({
      user,
      task,
      action: 'rework',
      signature,
      saveActionData: async () => ({ dataHash: reasonHash }),
    });
    return { ...result, reasonHash };
  }

  /**
   * T6 Hoàn thành, T7 Hủy. Khi nhiệm vụ kết thúc, toàn bộ chat bị xóa vĩnh viễn (BR-06); chỉ còn lại
   * "dấu vân tay" chatDigest ghi trong nhật ký. Thứ tự quan trọng:
   *   1. KHÓA phòng chat rồi mới tính dấu vân tay: không tin nhắn nào lọt vào sau lúc tính.
   *   2. Trong transaction: xóa chat, đóng nhiệm vụ, ghi nhật ký kèm chatDigest.
   *   3. Transaction lỗi (ví dụ nhiệm vụ vừa bị người khác đóng) thì MỞ LẠI phòng: chat vẫn còn
   *      nguyên, nhóm chat tiếp được ngay, không phải chờ 2 phút phòng tự mở.
   * Body đã được present kiểm TRƯỚC khi gọi hàm này: body sai thì không làm nhóm chat bị chặn.
   */
  async function close(user, task, action, { signature }) {
    const { chatDigest, chatCount } = await realtime.computeChatDigest(task.id); // khóa phòng + tính
    try {
      const result = await runner.runTaskAction({
        user,
        task,
        action,
        signature,
        saveActionData: async connection => {
          await realtime.purgeChat(connection, task.id); // cùng transaction: đóng lỗi thì chat còn
          return { dataHash: chatDigest, chatDigest, chatCount };
        },
      });
      return { ...result, chatDigest, chatCount };
    } catch (error) {
      realtime.unlockChat(task.id);
      throw error;
    }
  }

  return {
    createTask,
    listTasks,
    getTaskStats,
    listDeadlines,
    openTask,
    loadTaskDetails,
    listSubmissions,
    listHistory,
    listArchive,
    loadTaskForAction: access.loadTaskForAction,
    accept,
    feedback,
    submit,
    rework,
    close,
  };
}
