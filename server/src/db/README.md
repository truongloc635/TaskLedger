# server/src/db

Hàm truy vấn MySQL theo bảng. `pool.js` (M01) đã có `query`, `withTransaction`, `ping`.

| File                                                    | Bảng                                                                                              | Gói |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | --- |
| users.js, sessions.js, accessLogs.js                    | users, refresh_tokens, access_logs                                                                | M02 |
| tasks.js, submissions.js, attachments.js, taskEvents.js | tasks, task_members, task_feedbacks, submissions, attachments, task_events, task_event_chain_head | M05 |
| messages.js, tickets.js                                 | messages, ws_tickets                                                                              | M08 |
| securityEvents.js, bans.js                              | security_events, ip_bans                                                                          | M09 |

Quy tắc: chỉ câu SQL tham số hóa (`?`). ESLint báo lỗi nếu ghép SQL bằng template string.
