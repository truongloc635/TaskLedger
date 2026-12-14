// Router /api/v1/archive: KHO LƯU TRỮ của Lãnh đạo (gói M05-R08, BR-07).
//
// Khi nhiệm vụ kết thúc (Hoàn thành hoặc Đã hủy), chat bị xóa vĩnh viễn, Nhân viên chỉ còn thấy tiêu
// đề. Form giao và mọi phiên bản bài nộp chỉ còn lại ở đây, trong kho của Lãnh đạo đã giao việc.
// Mỗi nhiệm vụ kèm chatDigest: dấu vân tay cuộc trò chuyện đã xóa, đối chiếu được với nhật ký task_events.
import { Router } from 'express';
import { ROLE } from '@taskledger/shared';
import { requireAuth, requireRole } from '../../infra/inprocess/identity.js';
import { asyncHandler } from '../../../platform/http.js';
import { TASK_PAGE_SIZE } from '../../infra/mysql/taskRepository.js';
import { taskService } from '../../wiring.js';
import { archiveQuerySchema } from './schemas.js';

export const archiveRouter = Router();

// Chỉ Lãnh đạo: Nhân viên không có kho, Quản trị viên không tham gia nghiệp vụ (R-ACL-06).
archiveRouter.use(requireAuth, requireRole(ROLE.LEADER));

/**
 * "2026-12" -> khoảng thời gian [00:00 ngày 1/12/2026, 00:00 ngày 1/1/2027) theo giờ UTC, vì mọi
 * thời gian trong database lưu theo UTC (M01). Date.UTC tự lo chuyện tháng 12 sang năm sau.
 */
function toMonthRange(month) {
  const [year, monthNumber] = month.split('-').map(Number);
  return {
    monthStart: new Date(Date.UTC(year, monthNumber - 1, 1)),
    monthEnd: new Date(Date.UTC(year, monthNumber, 1)),
  };
}

// ---------- GET /archive?status=&month=&page= ----------
archiveRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const { status = null, month, page } = archiveQuerySchema.parse(req.query);
    const { monthStart, monthEnd } = month ? toMonthRange(month) : { monthStart: null, monthEnd: null };

    // leaderId lấy từ phiên: mỗi Lãnh đạo chỉ thấy kho của chính mình (R-ACL-02).
    const { taskRows, total } = await taskService.listArchive(req.user, {
      status,
      monthStart,
      monthEnd,
      page,
    });

    res.json({
      items: taskRows.map(taskRow => ({
        id: taskRow.id,
        encTitle: taskRow.enc_title,
        status: taskRow.status,
        classification: taskRow.classification,
        reworkCount: taskRow.rework_count,
        chatDigest: taskRow.chat_digest,
        chatCount: taskRow.chat_count,
        closedAt: taskRow.closed_at,
        keyWrap: taskRow.leader_key_wrap, // để giải mã tiêu đề
      })),
      total,
      page,
      pageSize: TASK_PAGE_SIZE,
    });
  }),
);
