// Router /api/v1/users: tra cứu người dùng phục vụ nghiệp vụ (identity/present; gói M05-R03).
//
// Hiện chỉ có GET /users/staff: danh sách Nhân viên để Lãnh đạo chọn khi giao nhiệm vụ (màn hình
// giao việc của M07). Khác với /admin/users của M02: ở đây chỉ trả vài trường công khai cần cho việc
// giao, không có trạng thái khóa, số lần đăng nhập sai... vốn chỉ Quản trị viên được xem.
import { Router } from 'express';
import { z } from 'zod';
import { ROLE } from '@taskledger/shared';
import { asyncHandler } from '../../../platform/http.js';
import { directoryService } from '../../wiring.js';
import { requireAuth, requireRole } from './middleware.js';

export const usersRouter = Router();

// Chỉ Lãnh đạo: chỉ họ giao việc. Nhân viên không cần, và không nên, biết danh sách đồng nghiệp cùng
// cấp mật và khóa công khai của họ.
usersRouter.use(requireAuth, requireRole(ROLE.LEADER));

// minClearance đến từ URL nên là chuỗi: z.coerce đổi sang số rồi mới kiểm tra 1..3.
const staffQuerySchema = z.object({ minClearance: z.coerce.number().int().min(1).max(3) }).strict();

// ---------- GET /users/staff?minClearance=2 ----------
//
// Vì sao lọc cấp mật ở server dù giao diện cũng lọc (R-ACL-03): để giao diện không bao giờ nhận được
// người không đủ cấp. Lúc tạo nhiệm vụ, POST /tasks vẫn kiểm lại từng thành viên (GĐ2), vì kẻ gian
// có thể bỏ qua danh sách này và tự gửi id bất kỳ.
usersRouter.get(
  '/staff',
  asyncHandler(async (req, res) => {
    const { minClearance } = staffQuerySchema.parse(req.query);
    const staffRows = await directoryService.listStaffForAssignment(minClearance);

    res.json({
      items: staffRows.map(staffRow => ({
        id: staffRow.id,
        displayName: staffRow.display_name,
        clearance: staffRow.clearance,
        publicKey: staffRow.public_key, // để trình duyệt Lãnh đạo bọc khóa nhiệm vụ cho người này
      })),
    });
  }),
);
