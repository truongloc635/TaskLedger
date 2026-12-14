# server/src/task/infra/mysql

Repository MySQL của phần nhiệm vụ (cài các port trong `application/port/ports.js`). Bảng `users`, `refresh_tokens`, `access_logs` thuộc phần identity (`identity/infra/mysql/`). Pool kết nối (`query`, `withTransaction`, `ping`) nằm ở `platform/pool.js`.

| File                                                                                        | Bảng                                                                                              | Gói |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | --- |
| taskRepository.js, submissionRepository.js, attachmentRepository.js, taskEventRepository.js | tasks, task_members, task_feedbacks, submissions, attachments, task_events, task_event_chain_head | M05 |
| messageRepository.js, wsTicketRepository.js                                                 | messages, ws_tickets                                                                              | M08 |

Quy tắc: chỉ câu SQL tham số hóa (`?`). ESLint báo lỗi nếu ghép SQL bằng template string.

Nợ còn lại (GĐ1d): vài câu vẫn JOIN bảng `users` của identity (tên người gửi chat, tên người làm trong nhật ký, chủ vé WebSocket, người trong phòng chat). Khi tách database (GĐ2) các câu này phải đổi sang hỏi danh bạ qua port `UserDirectory`.
