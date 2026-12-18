# server/src/task/infra/mysql

Repository MySQL của phần nhiệm vụ (cài các port trong `application/port/ports.js`). Bảng `users`, `refresh_tokens`, `access_logs` thuộc phần identity (`identity/infra/mysql/`). Kết nối tới schema `taskledger_task` (`query`, `withTransaction`, `ping`) nằm ở `db.js` (GĐ2c), tạo bằng `platform/pool.js`.

| File                                                                                        | Bảng                                                                                              | Gói |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | --- |
| taskRepository.js, submissionRepository.js, attachmentRepository.js, taskEventRepository.js | tasks, task_members, task_feedbacks, submissions, attachments, task_events, task_event_chain_head | M05 |
| messageRepository.js, wsTicketRepository.js                                                 | messages, ws_tickets                                                                              | M08 |

Quy tắc: chỉ câu SQL tham số hóa (`?`). ESLint báo lỗi nếu ghép SQL bằng template string.

Không câu nào đọc bảng của phần identity (`users`, `retired_user_keys`), kể cả bằng JOIN (GĐ1d): tên người gửi chat, tên và khóa ký của người làm trong nhật ký, người trong phòng chat, chủ vé WebSocket đều hỏi danh bạ qua port `UserDirectory`. Khóa ngoại giữa các bảng vẫn còn trong `01_schema.sql`; GĐ2 tách database thì bỏ.
