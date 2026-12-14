# server/src/db

Hàm truy vấn MySQL theo bảng của phần nhiệm vụ (bảng users, refresh_tokens, access_logs đã chuyển sang `identity/infra/mysql/` ở GĐ1b). Pool kết nối (`query`, `withTransaction`, `ping`) nằm ở `platform/pool.js`.

| File                                                    | Bảng                                                                                              | Gói |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | --- |
| tasks.js, submissions.js, attachments.js, taskEvents.js | tasks, task_members, task_feedbacks, submissions, attachments, task_events, task_event_chain_head | M05 |
| messages.js, tickets.js                                 | messages, ws_tickets                                                                              | M08 |
| securityEvents.js, bans.js                              | security_events, ip_bans                                                                          | M09 |

Quy tắc: chỉ câu SQL tham số hóa (`?`). ESLint báo lỗi nếu ghép SQL bằng template string.
