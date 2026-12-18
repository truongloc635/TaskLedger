-- =====================================================================
-- 08_split_schemas.sql · GĐ2c microservice: mỗi service một schema, một tài khoản MySQL
--
--   taskledger_identity  (identity_app): users, refresh_tokens, access_logs, security_events,
--                                        ip_bans, retired_user_keys
--   taskledger_task      (task_app):     tasks, task_members, task_feedbacks, submissions,
--                                        attachments, messages, task_events,
--                                        task_event_chain_head, ws_tickets
--   (ledger-service không có bảng nào: sổ của nó là contract trên chain)
--
-- Vì sao tách: trước đây một tài khoản taskledger_app đọc được mọi bảng, nên code nhiệm vụ JOIN thẳng
-- sang users. Tách schema và tài khoản thì MySQL tự chặn: task_app không có quyền gì trên
-- taskledger_identity. Muốn biết gì về người dùng, task-service phải hỏi identity-service.
--
-- Cách chạy:
--   Docker, volume trống: tự chạy SAU 01–07 (theo thứ tự tên file), nên chỉ việc dời bảng vừa tạo.
--   Database CŨ đang có dữ liệu (bản chạy chung): chạy bằng root, dữ liệu được GIỮ NGUYÊN:
--     docker exec -i -e MYSQL_PWD=<root> <container> mysql -uroot < database/08_split_schemas.sql
--   Sau đó: npm run db:password (đặt mật khẩu thật cho identity_app, task_app theo .env).
--
-- Dời bảng bằng RENAME TABLE: MySQL chỉ đổi chỗ, không chép dữ liệu, nên nhanh và giữ nguyên id,
-- AUTO_INCREMENT, chuỗi hash của nhật ký.
-- =====================================================================
SET NAMES utf8mb4;

CREATE DATABASE IF NOT EXISTS taskledger_identity CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
CREATE DATABASE IF NOT EXISTS taskledger_task     CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;

USE taskledger;

-- 1. Bỏ khóa ngoại trỏ sang users: khác schema (khác service) thì không giữ ràng buộc chéo được.
--    Đổi lại task-service tự kiểm người dùng qua identity-service lúc ghi (findTaskMemberCandidate),
--    giống task_events.actor_id và retired_user_keys.user_id vốn đã không có khóa ngoại.
--    Khóa ngoại TRONG cùng schema vẫn giữ: task_members -> tasks, refresh_tokens -> users...
ALTER TABLE tasks          DROP FOREIGN KEY fk_tasks_leader, DROP FOREIGN KEY fk_tasks_submitter;
ALTER TABLE task_members   DROP FOREIGN KEY fk_members_user;
ALTER TABLE task_feedbacks DROP FOREIGN KEY fk_feedbacks_user;
ALTER TABLE submissions    DROP FOREIGN KEY fk_submissions_user;
ALTER TABLE attachments    DROP FOREIGN KEY fk_att_owner;
ALTER TABLE messages       DROP FOREIGN KEY fk_messages_sender;
ALTER TABLE ws_tickets     DROP FOREIGN KEY fk_tickets_user;

-- 2. Trigger chống sửa, xóa nhật ký: MySQL không cho dời bảng có trigger sang schema khác, nên bỏ
--    trước rồi tạo lại ngay ở bước 4 (cả script chạy một mạch bằng root).
DROP TRIGGER IF EXISTS task_events_no_update;
DROP TRIGGER IF EXISTS task_events_no_delete;
DROP TRIGGER IF EXISTS task_event_chain_head_no_delete;
DROP TRIGGER IF EXISTS retired_user_keys_no_update;
DROP TRIGGER IF EXISTS retired_user_keys_no_delete;

-- 3. Dời bảng
RENAME TABLE
  taskledger.users                 TO taskledger_identity.users,
  taskledger.refresh_tokens        TO taskledger_identity.refresh_tokens,
  taskledger.access_logs           TO taskledger_identity.access_logs,
  taskledger.security_events       TO taskledger_identity.security_events,
  taskledger.ip_bans               TO taskledger_identity.ip_bans,
  taskledger.retired_user_keys     TO taskledger_identity.retired_user_keys,
  taskledger.tasks                 TO taskledger_task.tasks,
  taskledger.task_members          TO taskledger_task.task_members,
  taskledger.task_feedbacks        TO taskledger_task.task_feedbacks,
  taskledger.submissions           TO taskledger_task.submissions,
  taskledger.attachments           TO taskledger_task.attachments,
  taskledger.messages              TO taskledger_task.messages,
  taskledger.task_events           TO taskledger_task.task_events,
  taskledger.task_event_chain_head TO taskledger_task.task_event_chain_head,
  taskledger.ws_tickets            TO taskledger_task.ws_tickets;

-- 4. Tạo lại trigger ở schema mới (nội dung y như 01_schema.sql, 07_retired_user_keys.sql)
CREATE TRIGGER taskledger_task.task_events_no_update BEFORE UPDATE ON taskledger_task.task_events FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'task_events chỉ được ghi thêm, không được sửa';
CREATE TRIGGER taskledger_task.task_events_no_delete BEFORE DELETE ON taskledger_task.task_events FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'task_events chỉ được ghi thêm, không được xóa';
CREATE TRIGGER taskledger_task.task_event_chain_head_no_delete BEFORE DELETE ON taskledger_task.task_event_chain_head FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Không được xóa đầu chuỗi nhật ký';
CREATE TRIGGER taskledger_identity.retired_user_keys_no_update BEFORE UPDATE ON taskledger_identity.retired_user_keys FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'retired_user_keys chỉ được ghi thêm, không được sửa';
CREATE TRIGGER taskledger_identity.retired_user_keys_no_delete BEFORE DELETE ON taskledger_identity.retired_user_keys FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'retired_user_keys chỉ được ghi thêm, không được xóa';

-- 5. Event dọn dữ liệu hết hạn (03_events.sql) thuộc về schema cũ: tạo lại ở schema mới
DROP EVENT IF EXISTS ev_purge_access_logs;
DROP EVENT IF EXISTS ev_purge_security_events;
DROP EVENT IF EXISTS ev_purge_refresh_tokens;
DROP EVENT IF EXISTS ev_purge_ws_tickets;
DROP EVENT IF EXISTS ev_purge_ip_bans;

CREATE EVENT IF NOT EXISTS taskledger_identity.ev_purge_access_logs
  ON SCHEDULE EVERY 1 HOUR COMMENT 'Giữ nhật ký truy cập 90 ngày'
  DO DELETE FROM taskledger_identity.access_logs WHERE created_at < UTC_TIMESTAMP(3) - INTERVAL 90 DAY;
CREATE EVENT IF NOT EXISTS taskledger_identity.ev_purge_security_events
  ON SCHEDULE EVERY 1 HOUR COMMENT 'Giữ sự kiện an ninh 30 ngày'
  DO DELETE FROM taskledger_identity.security_events WHERE created_at < UTC_TIMESTAMP(3) - INTERVAL 30 DAY;
CREATE EVENT IF NOT EXISTS taskledger_identity.ev_purge_refresh_tokens
  ON SCHEDULE EVERY 1 HOUR
  DO DELETE FROM taskledger_identity.refresh_tokens WHERE expires_at < UTC_TIMESTAMP(3);
CREATE EVENT IF NOT EXISTS taskledger_identity.ev_purge_ip_bans
  ON SCHEDULE EVERY 1 MINUTE
  DO DELETE FROM taskledger_identity.ip_bans WHERE banned_until < UTC_TIMESTAMP(3);
CREATE EVENT IF NOT EXISTS taskledger_task.ev_purge_ws_tickets
  ON SCHEDULE EVERY 10 MINUTE
  DO DELETE FROM taskledger_task.ws_tickets WHERE expires_at < UTC_TIMESTAMP(3) - INTERVAL 10 MINUTE;

-- 6. Tài khoản riêng cho từng service, quyền tối thiểu như 02_app_user.sql (nhật ký chỉ INSERT, SELECT).
--    Mật khẩu mẫu ở đây được npm run db:password thay bằng mật khẩu ngẫu nhiên trong .env.
CREATE USER IF NOT EXISTS 'identity_app'@'%' IDENTIFIED BY 'Doi_Mat_Khau_Nay@2026';
GRANT SELECT, INSERT, UPDATE, DELETE ON taskledger_identity.users          TO 'identity_app'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON taskledger_identity.refresh_tokens TO 'identity_app'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON taskledger_identity.ip_bans        TO 'identity_app'@'%';
GRANT SELECT, INSERT ON taskledger_identity.access_logs       TO 'identity_app'@'%';
GRANT SELECT, INSERT ON taskledger_identity.security_events   TO 'identity_app'@'%';
GRANT SELECT, INSERT ON taskledger_identity.retired_user_keys TO 'identity_app'@'%';

CREATE USER IF NOT EXISTS 'task_app'@'%' IDENTIFIED BY 'Doi_Mat_Khau_Nay@2026';
GRANT SELECT, INSERT, UPDATE, DELETE ON taskledger_task.tasks          TO 'task_app'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON taskledger_task.task_members   TO 'task_app'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON taskledger_task.task_feedbacks TO 'task_app'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON taskledger_task.submissions    TO 'task_app'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON taskledger_task.attachments    TO 'task_app'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON taskledger_task.messages       TO 'task_app'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON taskledger_task.ws_tickets     TO 'task_app'@'%';
GRANT SELECT, INSERT ON taskledger_task.task_events           TO 'task_app'@'%';
GRANT SELECT, UPDATE ON taskledger_task.task_event_chain_head TO 'task_app'@'%';

-- 7. Bỏ tài khoản chung và schema cũ (đã trống sau bước 3)
DROP USER IF EXISTS 'taskledger_app'@'%';
DROP DATABASE taskledger;

FLUSH PRIVILEGES;
