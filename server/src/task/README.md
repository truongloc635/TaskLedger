# server/src/task

Gói M05: API nghiệp vụ nhiệm vụ, **bản tập trung** (không blockchain). Đặc tả trong `docs/03 Goi viec/M05 ...docx`, các mục 2, 3, 7, 8, 12 của tài liệu thiết kế.

**Nguyên tắc chung:**

- **Server chỉ lưu bản mã.** Trình duyệt mã hóa tiêu đề, mô tả, lý do, bài nộp và file đính kèm (M06). Server không có khóa nào.
- **Một nơi duy nhất đổi trạng thái: `runTaskAction.js`.** Mọi hành động T2–T7 đi cùng một khuôn trong **một transaction**:
  1. khóa dòng nhiệm vụ (`FOR UPDATE`);
  2. kiểm lại trạng thái;
  3. ghi dữ liệu của hành động;
  4. đổi trạng thái;
  5. ghi một dòng nhật ký `task_events`.
- **Nhật ký `task_events` thay cho blockchain.**
  - Mỗi dòng có: nhiệm vụ, hành động, người làm (lấy từ phiên), hash dữ liệu, thời điểm.
  - Tài khoản ứng dụng chỉ có quyền `INSERT`, `SELECT` trên bảng này, nên không sửa hay xóa được dòng cũ.
  - Trigger (`01_schema.sql`) từ chối mọi `UPDATE`, `DELETE`, kể cả của root.
  - **Chuỗi hash (GĐ5, `shared/src/auditChain.js`)**: `prev_hash` = `entry_hash` của dòng ngay trước, `entry_hash` = SHA-256 nội dung dòng kèm `prev_hash`. Sửa, xóa hay chèn một dòng là đứt chuỗi. Bảng `task_event_chain_head` giữ dòng cuối, vừa để khóa xếp hàng khi ghi (không rẽ nhánh), vừa để phát hiện xóa các dòng cuối.
  - **Chữ ký người làm (GĐ6, `domain/actionSignature.js`)**: mọi hành động (kể cả giao việc) gửi kèm `signature: { value, signedAt }`, ký bằng khóa ECDSA P-256 của người dùng trên câu `buildActionStatement` (shared). Server tự dựng lại câu từ `actorId` của phiên và `dataHash` NÓ tự tính, kiểm chữ ký TRƯỚC khi ghi nhật ký; sai thì 400 `INVALID_SIGNATURE`, rollback cả transaction. Chữ ký quá 5 phút: 400 `SIGNATURE_EXPIRED`. Gửi lại cùng chữ ký: 409 `SIGNATURE_REUSED` (cột `signature` UNIQUE). Tài khoản chưa có khóa ký: 409 `SIGNING_KEY_MISSING`. Hoàn thành, Hủy ký 32 byte 0 vì chatDigest chỉ có sau khi ký. Chữ ký nằm trong `entry_hash` (công thức v2).
  - **Biên nhận và mốc neo (GĐ7, `application/auditService.js`, `receipts.js`)**: mỗi hành động thành công trả kèm `receipt` (`eventId`, `entryHash`... có chữ ký server, câu `buildEventReceiptStatement` của shared). Trình duyệt cất biên nhận; tab "Kiểm tra toàn vẹn" so với nhật ký sau này. Quản trị viên xuất mốc neo đầu chuỗi (`GET /admin/task-events/anchor` hoặc `npm run anchor:export -w server`) và cất ngoài máy chủ; nạp lại (`POST /admin/task-events/anchor/verify` hoặc `npm run anchor:verify -w server <file>`) để chứng minh không dòng nào tới mốc đó bị viết lại, kể cả khi người sửa có root và đã tính lại cả chuỗi. Khóa ký của server là file PEM (`SERVER_SIGNING_KEY_FILE`, mặc định `server/keys/`, tự sinh lần đầu, không nằm trong MySQL); khóa công khai ở `GET /api/v1/server-key` (không cần đăng nhập).
  - Giới hạn: người có root vẫn có thể tính lại cả chuỗi từ chỗ sửa trở đi. GĐ7 chặn bằng cách đem hash đầu chuỗi ra ngoài (biên nhận, mốc neo).
  - **Neo lên chain (GĐ3 microservice)**: phần `server/src/ledger/` hỏi đầu chuỗi qua `ledgerHooks` (`index.js`) rồi ghi lên contract. Phần nhiệm vụ không biết gì về ledger: chain tắt thì nhiệm vụ vẫn chạy.

## Bảng chuyển trạng thái

| #   | Hành động  | Ai         | Từ trạng thái                    | Sang                    | `data_hash` trong nhật ký |
| --- | ---------- | ---------- | -------------------------------- | ----------------------- | ------------------------- |
| T1  | `create`   | Lãnh đạo   | (chưa có)                        | ASSIGNED                | formHash                  |
| T2  | `accept`   | Người nộp  | ASSIGNED                         | IN_PROGRESS             | 32 byte 0                 |
| T3  | `feedback` | Thành viên | ASSIGNED, IN_PROGRESS            | giữ nguyên, cờ phản hồi | reasonHash                |
| T4  | `submit`   | Người nộp  | IN_PROGRESS                      | SUBMITTED               | submissionHash            |
| T5  | `rework`   | Lãnh đạo   | SUBMITTED                        | IN_PROGRESS             | reasonHash                |
| T6  | `complete` | Lãnh đạo   | SUBMITTED                        | COMPLETED               | chatDigest                |
| T7  | `cancel`   | Lãnh đạo   | ASSIGNED, IN_PROGRESS, SUBMITTED | CANCELLED               | chatDigest                |

## API

| Method | Đường dẫn                    | Ai                   | Việc                                                                       |
| ------ | ---------------------------- | -------------------- | -------------------------------------------------------------------------- |
| GET    | `/users/staff?minClearance=` | Lãnh đạo             | Nhân viên ACTIVE, có khóa công khai, đủ cấp mật                            |
| POST   | `/tasks`                     | Lãnh đạo             | T1: lưu form giao, trả `{ id, status: 'ASSIGNED', formHash }`              |
| GET    | `/tasks?status=&page=`       | Lãnh đạo, Nhân viên  | Danh sách theo quyền, 20 nhiệm vụ mỗi trang                                |
| GET    | `/tasks/:id`                 | Thành viên, Lãnh đạo | Chi tiết, keyWrap của người gọi, file, phản hồi; ghi `TASK_OPENED`         |
| POST   | `/tasks/:id/accept`          | Người nộp            | T2, trả `{ status }`                                                       |
| POST   | `/tasks/:id/feedback`        | Thành viên           | T3, trả `{ feedbackId, reasonHash, status }`                               |
| POST   | `/tasks/:id/submissions`     | Người nộp            | T4, phiên bản mới, trả `{ submissionId, version, submissionHash, status }` |
| GET    | `/tasks/:id/submissions`     | Lãnh đạo             | Mọi phiên bản; ghi `SUBMISSION_OPENED`                                     |
| POST   | `/tasks/:id/rework`          | Lãnh đạo             | T5, trả `{ reasonHash, status }`                                           |
| POST   | `/tasks/:id/complete`        | Lãnh đạo             | T6: khóa chat, tính dấu vân tay, xóa chat, đóng nhiệm vụ                   |
| POST   | `/tasks/:id/cancel`          | Lãnh đạo             | T7: như T6 nhưng sang CANCELLED                                            |
| GET    | `/tasks/:id/history`         | Ai xem được nhiệm vụ | Nhật ký `task_events`, kèm tên người làm, `prevHash`, `entryHash`          |
| GET    | `/admin/task-events/verify`  | Quản trị viên        | Kiểm cả chuỗi hash: `{ ok, checkedCount, headHash, brokenAt? }`            |
| GET    | `/archive?status=&month=`    | Lãnh đạo             | Nhiệm vụ đã kết thúc của mình                                              |
| POST   | `/attachments`               | Lãnh đạo, Nhân viên  | Multipart `file`, `purpose`, `encMeta`; trả `id`, `sha256`                 |
| GET    | `/attachments/:id`           | Theo form chứa file  | Bản mã dạng `application/octet-stream`, tải xuống                          |

**Mã lỗi:**

- **404**: không có quyền xem, trả giống hệt khi không tồn tại (chống IDOR).
- **403**: là người trong nhiệm vụ nhưng sai vai.
- **409**: sai trạng thái, hoặc id nhiệm vụ đã có.
- **400**: dữ liệu sai.

## File (GĐ1c microservice: chia 4 lớp)

Phụ thuộc chỉ đi từ ngoài vào trong: `present` → `application` → `domain`; `infra` cài các port mà `application` khai báo; `wiring.js` lắp hai phía lại. ESLint (`eslint.config.js`) chặn import sai chiều và import thẳng sang `identity/`.

| Lớp / file                                                           | Việc                                                                                               |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `shared/src/taskStateMachine.js`                                     | Bảng T2–T7 dùng CHUNG với trình duyệt: ai làm, từ trạng thái nào, sang trạng thái nào              |
| `domain/policy.js`                                                   | Mọi quy tắc quyền: `canViewTask`, `canActOnTask`, `canViewSubmissions`                             |
| `domain/taskRules.js`                                                | Thứ tự 404 → 403 → 409, điều kiện tạo nhiệm vụ, điều kiện thành viên, ai nhận thông báo            |
| `domain/actionSignature.js`                                          | Kiểm chữ ký hành động (hàm thuần, khóa ký do application truyền vào)                               |
| `application/port/ports.js`                                          | Hợp đồng các port: repository, Realtime, ServerSigner, FileStorage, UserDirectory, AccessLog       |
| `application/taskAccess.js`                                          | `loadVisibleTask`, `loadTaskForAction`, `findCallerKeyWrap`                                        |
| `application/taskActionRunner.js`                                    | Chạy hành động T2–T7: transaction, `FOR UPDATE`, kiểm chữ ký, ghi nhật ký, báo realtime sau COMMIT |
| `application/taskService.js`                                         | Tạo, danh sách, chi tiết, bài nộp, nhật ký, kho lưu trữ, các hành động                             |
| `application/attachmentService.js`                                   | Upload, quyền tải file                                                                             |
| `application/auditService.js`, `receipts.js`                         | Kiểm chuỗi, mốc neo, biên nhận (A GĐ5, GĐ7)                                                        |
| `application/chatService.js`, `wsTicketService.js`                   | Vào phòng chat, lưu tin, lịch sử; vé WebSocket                                                     |
| `application/overdueService.js`                                      | Một lượt kiểm quá hạn                                                                              |
| `infra/mysql/*Repository.js`                                         | Truy vấn, chỉ dùng SQL tham số `?`                                                                 |
| `infra/realtime/`                                                    | Kết nối WebSocket, phòng chat, khóa phòng, xóa chat                                                |
| `infra/security/serverSigningKey.js`, `infra/storage/fileStorage.js` | Khóa ký của server (file PEM), cất file đã mã hóa                                                  |
| `infra/inprocess/identity.js`                                        | Adapter sang phần identity (middleware, danh bạ, nhật ký truy cập). GĐ2 thay bằng HTTP             |
| `present/http/`                                                      | Router express, schema zod, `taskViews.js` chọn trường trả ra                                      |
| `present/ws/`                                                        | WebSocket server, pipeline, nhịp tim, handler                                                      |
| `present/jobs/overdue.js`                                            | Hẹn giờ 5 phút cho job quá hạn                                                                     |
| `wiring.js`, `index.js`                                              | Nối dây; cửa ra duy nhất cho code bên ngoài `task/`                                                |
| `../../../shared/src/taskHashes.js`                                  | `computeFormHash`, `computeSubmissionHash`, `computeReasonHash`, dùng chung với trình duyệt        |
| `../identity/present/http/usersRoutes.js`                            | Danh sách nhân viên để giao việc (phần identity)                                                   |

## Dùng ở gói khác

- **M08:**
  - Phòng chat kiểm quyền bằng `canViewTask` trong `domain/policy.js`.
  - `computeChatDigest`, `purgeChat(connection, taskId)`, `unlockChat`, `broadcastToTask`, `notifyUser` là bản thật (xem `present/ws/README.md`).
  - Thông báo gửi đi theo đúng định dạng mục 9.3: `task.updated { taskId, status, hasFeedback }` và `notify { kind, taskId }` với kind `ASSIGNED`, `FEEDBACK`, `SUBMITTED`, `REWORK`, `OVERDUE`, `CLOSED`.
- **M02:** `findOpenTasksAbove` là bản thật.

## Khác với tài liệu

- **Bỏ blockchain.**
  - Không còn trạng thái `PENDING_CHAIN`, không còn ví, `confirm-tx`, `chain-history`.
  - Lịch sử nằm ở `GET /tasks/:id/history`.
- **Công thức hash v2.** formHash băm id tài khoản thay cho địa chỉ ví; submissionHash băm id nhiệm vụ thay cho số nhiệm vụ trên chain.
- **`deadline` trong `POST /tasks` là số giây (Unix time)**, cùng đơn vị với công thức formHash.
- **`findOpenTasksAbove` trả `{ id, classification, status }`, không có `title`.**
  - Tiêu đề là bản mã, Quản trị viên không đọc được.
  - Hàm tính cả nhiệm vụ mà người đó là **Lãnh đạo tạo ra**, không chỉ là thành viên.
- **`GET /users/staff` chỉ trả người đã có khóa công khai.** Chưa có khóa thì không bọc được khóa nhiệm vụ cho người đó.
- **Lý do làm lại (T5) không lưu vào bảng nào.** Theo bảng T5, lý do được đăng vào chat (M08); nhật ký chỉ giữ hash.
- **Thành viên gọi `GET /tasks/:id/submissions` nhận 404, không phải 403.**

## Tiêu chí nghiệm thu (test trong `server/test/`)

| #   | Tiêu chí                                  | Test                                                                                                |
| --- | ----------------------------------------- | --------------------------------------------------------------------------------------------------- |
| 1   | IDOR trả 404                              | `tasks.test.js` "Nghiệm thu 1 (IDOR)", `policy.test.js` "Nghiệm thu 1"                              |
| 2   | Thiếu cấp mật không thấy                  | `tasks.test.js` và `policy.test.js` "Nghiệm thu 2"                                                  |
| 3   | formHash khớp trình duyệt                 | `shared/test/taskHashes.test.js` với file mẫu `shared/test/fixtures/formHash.json` (M06 dùng chung) |
| 4   | Chuyển sai T1–T7 bị từ chối               | `tasks.test.js` "Nghiệm thu 4"                                                                      |
| 5   | Tìm câu đã nhập trong mọi bảng không thấy | `tasks.test.js` "Nghiệm thu 5"                                                                      |
| 6   | Lỗi giữa chừng không để lại dòng nào      | `tasks.test.js` "Nghiệm thu 6", "Transaction: ... rollback"                                         |

**R13** được kiểm hai lớp:

- ESLint chặn template string chứa SQL kèm `${`.
- Chạy grep để kiểm thêm:

```sh
grep -rnE '`[^`]*\b(SELECT|INSERT|UPDATE|DELETE)\b[^`]*\$\{' server/src --include=*.js | grep -v ws/vulnerable
```

Lệnh không in ra gì nghĩa là đạt.
