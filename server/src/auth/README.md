# server/src/auth

Gói M02: xác thực, 2FA, khóa tài khoản, phiên, CSRF, giới hạn tần suất, nhật ký truy cập. Đặc tả trong `docs/03 Goi viec/M02 ...docx`, mục 10 và 12 của tài liệu thiết kế.

## Dùng ở gói khác (M04, M05, M08, M09)

```js
import { requireAuth, requireRole, logAccess, asyncHandler, httpError } from '../auth/index.js';

router.get('/tasks/:id', requireAuth, asyncHandler(async (req, res) => {
  // req.user = { id, username, role, clearance, wallet, setupDone }
  const task = await findTask(req.params.id, req.user);           // tự lọc theo quyền (chống IDOR)
  if (!task) throw httpError(404, 'TASK_NOT_FOUND', 'Không tìm thấy nhiệm vụ.');
  await logAccess('TASK_OPENED', { userId: req.user.id, username: req.user.username, targetId: task.id }, req);
  res.json(task);
}));
router.post('/tasks', requireAuth, requireRole('LEADER'), asyncHandler(...));
```

- **`requireAuth`** dùng cho mọi API nghiệp vụ. Hàm này đọc lại user và kiểm phiên còn sống ở mỗi request, nên vô hiệu hóa, đổi vai trò hay đăng xuất đều có tác dụng ngay. Tài khoản chưa đổi mật khẩu tạm hoặc chưa bật 2FA nhận **403 `SETUP_REQUIRED`** tự động, các gói không cần kiểm thêm.
- `requireSession` cho phép cả tài khoản chưa thiết lập xong. Chỉ M02 dùng, cho `/auth/me`, `/auth/password`, `/auth/2fa/*`, `/auth/logout`.
- **`logAccess`** ghi đồng bộ, nên luôn `await` trước khi trả response. `event` phải nằm trong ENUM của bảng `access_logs`. `targetId` chỉ là mã đối tượng, **không bao giờ** là mật khẩu, token, mã 2FA hay nội dung mật.
- Lỗi: `throw httpError(status, code, message, extra?)`, response có dạng `{ error: { code, message, ...extra } }`. Lỗi zod (`schema.parse`) tự thành 400 `VALIDATION`.
- **CSRF** đã chặn sẵn ở `app.js` cho mọi POST, PUT, PATCH, DELETE dưới `/api`. Router mới không cần làm gì thêm.

## Hàm giả chờ gói khác (`server/src/integrations/index.js`)

| Hàm                                 | Gói                  | Gọi khi                                                                                         |
| ----------------------------------- | -------------------- | ----------------------------------------------------------------------------------------------- |
| `findOpenTasksAbove(userId, level)` | M05 (đã có bản thật) | Quản trị viên hạ cấp mật; có kết quả thì trả 409 kèm danh sách `{ id, classification, status }` |
| `syncMember(userId)`                | M04                  | Đổi vai trò, cấp mật, trạng thái                                                                |
| `disconnectUser(userId)`            | M08                  | Vô hiệu hóa tài khoản                                                                           |

Khi làm gói của mình, thay thân hàm tương ứng và giữ nguyên chữ ký.

## Ghi chú cho client (M07)

- **Luồng đăng nhập:**
  1. `POST /auth/login` trả `next`:
     - `TOTP`: gọi tiếp `POST /auth/2fa/verify`;
     - `SETUP`: hiện SC03;
     - `DONE`: vào ứng dụng.
  2. Thứ tự các bước ở SC03: `POST /auth/password` (chưa cần mã 2FA), rồi `/auth/2fa/setup` và `/auth/2fa/enable`, rồi `PUT /me/keys`.
- **CSRF:** đọc cookie `csrf` (không HttpOnly) rồi gắn vào header `X-CSRF-Token` của mọi request ghi. `login` và `2fa/verify` không cần header này.
- **Hết phiên:**
  - Nhận 401 thì gọi `POST /auth/refresh` một lần, sau đó gọi lại request ban đầu. Refresh vẫn 401 thì về trang đăng nhập.
  - **Không gọi refresh song song**, kể cả từ nhiều tab. Hãy dùng chung một promise: token bị xoay vòng hai lần sẽ bị coi là đánh cắp, và mọi phiên bị thu hồi.
- **Sai mật khẩu cũ khi đổi mật khẩu** trả 400 `WRONG_PASSWORD`, không phải 401. Phiên vẫn còn, đừng chuyển về trang đăng nhập.
- **Chính sách mật khẩu:** `passwordProblems(password, username)` và `PASSWORD_RULES` trong `@taskledger/shared` trả đúng các mã lỗi server dùng.
- **Khóa bí mật bọc bằng mật khẩu khóa:** `encPrivateKey = { ct, iv, salt, iterations }`, trong đó `ct`, `iv`, `salt` là base64 chuẩn; `iv` 12 byte, `salt` 16 byte, `iterations` từ 310000 trở lên.

## File

| File           | Việc                                                                     |
| -------------- | ------------------------------------------------------------------------ |
| `index.js`     | Xuất `requireAuth`, `requireSession`, `requireRole`, `csrf`, `logAccess` |
| `password.js`  | Argon2id, hash giả chống dò tài khoản, sinh mật khẩu tạm                 |
| `lockout.js`   | Sai 5 lần thì khóa 15 phút; lần khóa thứ 3 thì `LOCKED` (mục 10.2)       |
| `totp.js`      | Bí mật mã hóa AES-256-GCM, lệch ±1 chu kỳ, mỗi mã dùng một lần           |
| `session.js`   | Refresh token 7 ngày xoay vòng, phát hiện dùng lại, đăng xuất            |
| `tokens.js`    | JWT HS256: access (15 phút, có `sid`), pre2fa (5 phút)                   |
| `cookies.js`   | `tl_at`, `tl_rt`, `tl_pre` (HttpOnly), `csrf`                            |
| `csrf.js`      | Double-submit, so sánh thời gian hằng số                                 |
| `rateLimit.js` | 10 request/phút/IP cho login, 2fa/verify, đổi mật khẩu                   |
| `accessLog.js` | `logAccess`                                                              |
| `timing.js`    | Thời gian tối thiểu 300 ms cho đăng nhập thất bại                        |
| `schemas.js`   | Schema zod strict của nhóm auth, me, admin                               |
| `errors.js`    | `httpError`, `asyncHandler`, middleware trả lỗi                          |

## Khác với tài liệu

- **Dùng lại refresh token:** ENUM của `access_logs` không có loại sự kiện riêng, nên ghi `LOGIN_FAIL` với `target = 'REFRESH_TOKEN_REUSE'`.
- **Thu hồi toàn bộ khi dùng lại token:** chỉ token **đã bị xoay vòng** mới kích hoạt thu hồi mọi phiên. Token cuối của một phiên đã đóng (đăng xuất, đổi mật khẩu ở máy khác, bị thu hồi) chỉ bị từ chối. Nếu không, thiết bị khác gửi cookie cũ lên sẽ đăng xuất luôn cả máy vừa đổi mật khẩu.
- **Miễn CSRF:** `/auth/login` và `/auth/2fa/verify` chạy trước khi có cookie `csrf` (mục 12 của tài liệu thiết kế). Hai endpoint này chỉ nhận JSON, nên form của trang khác không gọi được.
- **Mã 2FA khi đổi mật khẩu:** đã bật 2FA thì bắt buộc mã. Chưa bật (bước đầu của SC03) thì chỉ cần mật khẩu cũ.
