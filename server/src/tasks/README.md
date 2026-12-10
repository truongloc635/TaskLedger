# server/src/tasks

Gói M05: API nghiệp vụ nhiệm vụ. Đặc tả trong `docs/03 Goi viec/M05 ...docx`, các mục 2, 3, 7, 8, 12 của tài liệu thiết kế.

**Nguyên tắc chung:**

- **Server chỉ lưu bản mã.** Trình duyệt mã hóa tiêu đề, mô tả, lý do, bài nộp và file đính kèm (M06). Server không có khóa nào.
- **Blockchain là nguồn sự thật (BR-09).** Các API chỉ lưu bản mã, tự tính hash, rồi trả tham số để trình duyệt ký giao dịch. Trạng thái chỉ đổi trong `applyChainEvent`, sau khi M04 đã xác minh giao dịch.

## API

| Method | Đường dẫn                    | Ai                   | Việc                                                               |
| ------ | ---------------------------- | -------------------- | ------------------------------------------------------------------ |
| GET    | `/users/staff?minClearance=` | Lãnh đạo             | Nhân viên ACTIVE, có ví, có khóa công khai, đủ cấp mật             |
| POST   | `/tasks`                     | Lãnh đạo             | Lưu form giao, trả `formHash` và `createTaskArgs`                  |
| GET    | `/tasks?status=&page=`       | Lãnh đạo, Nhân viên  | Danh sách theo quyền, 20 nhiệm vụ mỗi trang                        |
| GET    | `/tasks/:id`                 | Thành viên, Lãnh đạo | Chi tiết, keyWrap của người gọi, file, phản hồi; ghi `TASK_OPENED` |
| POST   | `/tasks/:id/feedback`        | Thành viên           | T3, trả `reasonHash` và `contractCall`                             |
| POST   | `/tasks/:id/submissions`     | Người nộp            | T4, phiên bản mới, trả `submissionHash` và `contractCall`          |
| GET    | `/tasks/:id/submissions`     | Lãnh đạo             | Các phiên bản đã lên chain; ghi `SUBMISSION_OPENED`                |
| POST   | `/tasks/:id/rework`          | Lãnh đạo             | T5, trả `reasonHash` và `contractCall`                             |
| GET    | `/tasks/:id/chat-digest`     | Lãnh đạo             | Dấu vân tay chat; `contractCalls.complete` và `.cancel`            |
| GET    | `/archive?status=&month=`    | Lãnh đạo             | Nhiệm vụ đã kết thúc của mình                                      |
| POST   | `/attachments`               | Lãnh đạo, Nhân viên  | Multipart `file`, `purpose`, `encMeta`; trả `id`, `sha256`         |
| GET    | `/attachments/:id`           | Theo form chứa file  | Bản mã dạng `application/octet-stream`, tải xuống                  |

**Mã lỗi:**

- **404**: không có quyền xem, trả giống hệt khi không tồn tại (chống IDOR).
- **403**: là người trong nhiệm vụ nhưng sai vai.
- **409**: sai trạng thái, hoặc id nhiệm vụ đã có.
- **400**: dữ liệu sai.
- **422**: sự kiện chain không hợp lệ (`applyChainEvent`).

## File

| File                                                                   | Việc                                                                                        |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `../policy.js`                                                         | Mọi quy tắc quyền: `canViewTask`, `canActOnTask`, `canViewSubmissions`, bảng T2–T7          |
| `access.js`                                                            | `loadVisibleTask` (404), `loadTaskForAction` (404, 403, 409, 400)                           |
| `schemas.js`                                                           | Schema zod của mọi body và query                                                            |
| `applyChainEvent.js`                                                   | Máy trạng thái T1–T7: transaction, `FOR UPDATE`, chống áp dụng trùng theo `tx_hash`         |
| `../routes/tasks.js`                                                   | Tạo, danh sách, chi tiết, xem bài nộp                                                       |
| `../routes/taskActions.js`                                             | Phản hồi, nộp bài, làm lại, dấu vân tay chat                                                |
| `../routes/attachments.js`                                             | Upload, tải file                                                                            |
| `../routes/archive.js`                                                 | Kho lưu trữ                                                                                 |
| `../routes/users.js`                                                   | Danh sách nhân viên để giao việc                                                            |
| `../jobs/overdue.js`                                                   | Báo quá hạn mỗi 5 phút                                                                      |
| `../db/tasks.js`, `submissions.js`, `attachments.js`, `chainEvents.js` | Truy vấn, chỉ dùng SQL tham số `?`                                                          |
| `../../../shared/src/taskHashes.js`                                    | `computeFormHash`, `computeSubmissionHash`, `computeReasonHash`, dùng chung với trình duyệt |

## Dùng ở gói khác

- **M04:**
  - Gọi `applyChainEvent({ id }, { txHash, taskId, action, actor, dataHash, block, at })` từ `tasks/applyChainEvent.js`.
  - Hàm trả `{ applied: true, status }` hoặc `{ applied: false, reason: 'DUPLICATE' }`.
  - Sự kiện sai thì hàm ném lỗi 422 kèm mã: `INVALID_TRANSITION`, `HASH_MISMATCH`, `TASK_MISMATCH`, `CHAT_DIGEST_MISMATCH`.
- **M08:**
  - Phòng chat kiểm quyền bằng `canViewTask` trong `policy.js`.
  - `computeChatDigest`, `purgeChat(connection, taskId)`, `broadcastToTask`, `notifyUser` đã là bản thật (xem `server/src/ws/README.md`).
  - Thông báo gửi đi theo đúng định dạng mục 9.3: `task.updated { taskId, status, hasFeedback }` và `notify { kind, taskId }` với kind `ASSIGNED`, `FEEDBACK`, `SUBMITTED`, `REWORK`, `OVERDUE`, `CLOSED`.
- **M02:** `findOpenTasksAbove` đã là bản thật.

## Khác với tài liệu

- **`deadline` trong `POST /tasks` là số giây (Unix time).** Contract và công thức formHash cùng dùng đơn vị này.
- **`findOpenTasksAbove` trả `{ id, classification, status }`, không có `title`.**
  - Tiêu đề là bản mã, Quản trị viên không đọc được.
  - Hàm tính cả nhiệm vụ mà người đó là **Lãnh đạo tạo ra**, không chỉ là thành viên.
- **`GET /users/staff` chỉ trả người đã có khóa công khai.** Chưa có khóa thì không bọc được khóa nhiệm vụ cho người đó.
- **Nhân viên không thấy nhiệm vụ `PENDING_CHAIN`**, tức là chưa được blockchain xác nhận.
- **Phản hồi (T3) và bài nộp (T4) chỉ hiện khi đã có `tx_hash`.** Lưu mà không ký giao dịch thì coi như chưa gửi.
- **Lý do làm lại (T5) không lưu vào bảng nào.** Theo bảng T5, lý do được đăng vào chat (M08).
- **Thành viên gọi `GET /tasks/:id/submissions` nhận 404, không phải 403.**

## Tiêu chí nghiệm thu (test trong `server/test/`)

| #   | Tiêu chí                                  | Test                                                                                                |
| --- | ----------------------------------------- | --------------------------------------------------------------------------------------------------- |
| 1   | IDOR trả 404                              | `tasks.test.js` "Nghiệm thu 1 (IDOR)", `policy.test.js` "Nghiệm thu 1"                              |
| 2   | Thiếu cấp mật không thấy                  | `tasks.test.js` và `policy.test.js` "Nghiệm thu 2"                                                  |
| 3   | formHash khớp trình duyệt                 | `shared/test/taskHashes.test.js` với file mẫu `shared/test/fixtures/formHash.json` (M06 dùng chung) |
| 4   | Chuyển sai T1–T7 bị từ chối               | `applyChainEvent.test.js`, `tasks.test.js` "Nghiệm thu 4"                                           |
| 5   | Tìm câu đã nhập trong mọi bảng không thấy | `tasks.test.js` "Nghiệm thu 5"                                                                      |
| 6   | Lỗi giữa chừng không để lại dòng nào      | `tasks.test.js` "Nghiệm thu 6", "Transaction: ... rollback"                                         |

**R13** được kiểm hai lớp:

- ESLint chặn template string chứa SQL kèm `${`.
- Chạy grep để kiểm thêm:

```sh
grep -rnE '`[^`]*\b(SELECT|INSERT|UPDATE|DELETE)\b[^`]*\$\{' server/src --include=*.js | grep -v ws/vulnerable
```

Lệnh không in ra gì nghĩa là đạt.
