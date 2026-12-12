-- =====================================================================
-- 02_app_user.sql · Tài khoản MySQL riêng cho ứng dụng, quyền tối thiểu
--
-- TRƯỚC KHI CHẠY: đổi mật khẩu ở dòng CREATE USER và ghi cùng giá trị vào
-- MYSQL_PASSWORD trong file .env của server.
--
-- Ứng dụng KHÔNG dùng tài khoản root. Các bảng nhật ký access_logs,
-- task_events và security_events chỉ cho INSERT và SELECT: kể cả khi server bị chiếm quyền,
-- kẻ tấn công không sửa hay xóa được nhật ký qua tài khoản này.
-- =====================================================================
SET NAMES utf8mb4;

CREATE USER IF NOT EXISTS 'taskledger_app'@'%' IDENTIFIED BY 'Doi_Mat_Khau_Nay@2026';

-- Bảng nghiệp vụ: đọc, thêm, sửa, xóa
GRANT SELECT, INSERT, UPDATE, DELETE ON taskledger.users           TO 'taskledger_app'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON taskledger.tasks           TO 'taskledger_app'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON taskledger.task_members    TO 'taskledger_app'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON taskledger.task_feedbacks  TO 'taskledger_app'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON taskledger.submissions     TO 'taskledger_app'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON taskledger.attachments     TO 'taskledger_app'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON taskledger.messages        TO 'taskledger_app'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON taskledger.refresh_tokens  TO 'taskledger_app'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON taskledger.ws_tickets      TO 'taskledger_app'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON taskledger.ip_bans         TO 'taskledger_app'@'%';

-- Bảng chỉ ghi thêm (append-only): không có UPDATE, DELETE
GRANT SELECT, INSERT ON taskledger.access_logs     TO 'taskledger_app'@'%';
GRANT SELECT, INSERT ON taskledger.task_events     TO 'taskledger_app'@'%';
-- Đầu chuỗi: cần UPDATE để dời đầu chuỗi sau mỗi lần ghi (và để SELECT ... FOR UPDATE được). Sửa bậy
-- bảng này không xóa được nhật ký, chỉ làm phép kiểm chuỗi báo lỗi, nên không mở thêm lỗ hổng.
GRANT SELECT, UPDATE ON taskledger.task_event_chain_head TO 'taskledger_app'@'%';
GRANT SELECT, INSERT ON taskledger.security_events TO 'taskledger_app'@'%';

FLUSH PRIVILEGES;
