# server/src/identity

Phần **tài khoản, phiên, phân quyền** (gói M02 cũ): xác thực, 2FA, khóa tài khoản, phiên, CSRF, giới hạn tần suất, nhật ký truy cập, quản trị tài khoản, khóa công khai của người dùng. Đặc tả trong `docs/03 Goi viec/M02 ...docx`, mục 10 và 12 của tài liệu thiết kế.

Từ GĐ1b microservice, phần này chia 4 lớp theo cách của chat-system (xem `platform/README.md`). Đến GĐ2 nó tách thành **identity-service**.

## Bốn lớp

```
domain/          luật thuần, không đọc ghi gì bên ngoài
  user.js          trạng thái, đã thiết lập xong chưa, vai trò ↔ cấp mật, planAccountChange (Quản trị viên sửa tài khoản)
  lockout.js       sai 5 lần khóa 15 phút, lần khóa thứ 3 khóa hẳn (failureOutcome, lockState)
  keys.js          khóa công khai phải nằm trên P-256, khóa ký khác khóa mã hóa
  tempPassword.js  sinh mật khẩu tạm
application/     use case: nối các bước, gọi port
  authService.js       đăng nhập 2 bước, 2FA, đổi mật khẩu, gia hạn, đăng xuất, authenticate
  adminService.js      tạo, sửa, mở khóa, đặt lại mật khẩu, cấp lại khóa, xem nhật ký
  keyService.js        đặt, đọc khóa công khai của chính mình
  directoryService.js  danh bạ cho phần nhiệm vụ (ai đủ cấp mật, khóa công khai của ai)
  port/ports.js        mô tả các port: UserRepository, SessionStore, AccessLog, PasswordHasher, TokenService, TotpService, TaskContext
infra/           cài đặt port
  mysql/userRepository.js, sessionRepository.js, accessLogRepository.js   mọi câu SQL của bảng users, refresh_tokens, access_logs
  sessionStore.js                 refresh token 7 ngày xoay vòng, phát hiện dùng lại
  security/passwordHasher.js      argon2id, hash giả chống dò tài khoản
  security/tokens.js              JWT HS256: access (15 phút, có sid), pre2fa (5 phút)
  security/totp.js                bí mật mã hóa AES-256-GCM, lệch ±1 chu kỳ, mỗi mã dùng một lần
  inprocess/taskContext.js        hỏi phần nhiệm vụ (GĐ2 thay bằng gọi HTTP)
present/http/    route express, middleware, cookie, CSRF, giới hạn tần suất, schema zod, đổi dạng trả client
wiring.js        lắp infra vào use case
index.js         cửa ra cho phần còn lại của server
```

Use case ném `appError(ERROR_KIND.CONFLICT, ...)` (platform/errors.js), không ném mã HTTP: `errorHandler` mới đổi loại lỗi thành 400, 401, 404, 409, 423.

## Dùng ở phần khác (nhiệm vụ, chat)

Chỉ import từ `identity/index.js`:

```js
import { requireAuth, requireRole, logAccess, directoryService } from '../identity/index.js';
import { asyncHandler, httpError } from '../platform/http.js';

router.get('/tasks/:id', requireAuth, asyncHandler(async (req, res) => {
  // req.user = { id, username, role, clearance, setupDone }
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

## Gọi sang phần nhiệm vụ

Identity cần hỏi phần nhiệm vụ hai việc, qua port `TaskContext` (`infra/inprocess/taskContext.js`):

| Hàm                                 | Gọi khi                                                                                         |
| ----------------------------------- | ----------------------------------------------------------------------------------------------- |
| `findOpenTasksAbove(userId, level)` | Quản trị viên hạ cấp mật; có kết quả thì trả 409 kèm danh sách `{ id, classification, status }` |
| `disconnectUser(userId)`            | Vô hiệu hóa tài khoản, đổi vai trò, cấp lại khóa                                                |

Adapter gọi `identityHooks` ở `task/index.js` bằng `import()` lúc gọi (tránh vòng import: phần nhiệm vụ cũng import `identity/index.js` để lấy `requireAuth`). ESLint chỉ cho adapter này import `task/index.js`, không thò vào lớp bên trong của `task/`.

Chiều ngược lại, phần nhiệm vụ hỏi identity qua `directoryService` (danh bạ): ai đủ điều kiện làm thành viên, khóa công khai, khóa ký (cả khóa đã thôi dùng), tên hiển thị, hồ sơ quyền. Phần nhiệm vụ không còn câu SQL nào đọc bảng `users` hay `retired_user_keys`.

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
- **Khóa của người dùng (A GĐ9):** `PUT /me/keys` chỉ nhận hai khóa CÔNG KHAI `{ publicKey, signingPublicKey }`. Gửi kèm `encPrivateKey` bị 400: khóa bí mật đã bọc chỉ cất trên thiết bị đã tạo khóa, server không giữ.

## Khác với tài liệu

- **Dùng lại refresh token:** ENUM của `access_logs` không có loại sự kiện riêng, nên ghi `LOGIN_FAIL` với `target = 'REFRESH_TOKEN_REUSE'`.
- **Thu hồi toàn bộ khi dùng lại token:** chỉ token **đã bị xoay vòng** mới kích hoạt thu hồi mọi phiên. Token cuối của một phiên đã đóng (đăng xuất, đổi mật khẩu ở máy khác, bị thu hồi) chỉ bị từ chối. Nếu không, thiết bị khác gửi cookie cũ lên sẽ đăng xuất luôn cả máy vừa đổi mật khẩu.
- **Miễn CSRF:** `/auth/login` và `/auth/2fa/verify` chạy trước khi có cookie `csrf` (mục 12 của tài liệu thiết kế). Hai endpoint này chỉ nhận JSON, nên form của trang khác không gọi được.
- **Mã 2FA khi đổi mật khẩu:** đã bật 2FA thì bắt buộc mã. Chưa bật (bước đầu của SC03) thì chỉ cần mật khẩu cũ.
