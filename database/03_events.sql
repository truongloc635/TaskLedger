-- =====================================================================
-- 03_events.sql · Dọn dữ liệu hết hạn bằng Event Scheduler của MySQL
--
-- Cần bật event_scheduler. Docker đã bật sẵn (--event-scheduler=ON).
-- Chạy tay: thêm event_scheduler=ON vào my.cnf, hoặc chạy
--   SET GLOBAL event_scheduler = ON;   (mất sau khi khởi động lại MySQL)
--
-- Event chạy với quyền người tạo (root), nên xóa được access_logs và
-- security_events dù tài khoản ứng dụng không có quyền DELETE trên 2 bảng này.
-- Nhiệm vụ PENDING_CHAIN quá 15 phút KHÔNG xóa ở đây vì còn phải xóa file
-- trên đĩa: server làm việc đó (gói M04).
-- =====================================================================
SET NAMES utf8mb4;
USE taskledger;

CREATE EVENT IF NOT EXISTS ev_purge_access_logs
  ON SCHEDULE EVERY 1 HOUR
  COMMENT 'Giữ nhật ký truy cập 90 ngày'
  DO DELETE FROM access_logs WHERE created_at < UTC_TIMESTAMP(3) - INTERVAL 90 DAY;

CREATE EVENT IF NOT EXISTS ev_purge_security_events
  ON SCHEDULE EVERY 1 HOUR
  COMMENT 'Giữ sự kiện an ninh 30 ngày'
  DO DELETE FROM security_events WHERE created_at < UTC_TIMESTAMP(3) - INTERVAL 30 DAY;

CREATE EVENT IF NOT EXISTS ev_purge_refresh_tokens
  ON SCHEDULE EVERY 1 HOUR
  DO DELETE FROM refresh_tokens WHERE expires_at < UTC_TIMESTAMP(3);

CREATE EVENT IF NOT EXISTS ev_purge_ws_tickets
  ON SCHEDULE EVERY 10 MINUTE
  DO DELETE FROM ws_tickets WHERE expires_at < UTC_TIMESTAMP(3) - INTERVAL 10 MINUTE;

CREATE EVENT IF NOT EXISTS ev_purge_wallet_nonces
  ON SCHEDULE EVERY 10 MINUTE
  DO DELETE FROM wallet_nonces WHERE expires_at < UTC_TIMESTAMP(3) - INTERVAL 10 MINUTE;

CREATE EVENT IF NOT EXISTS ev_purge_ip_bans
  ON SCHEDULE EVERY 1 MINUTE
  DO DELETE FROM ip_bans WHERE banned_until < UTC_TIMESTAMP(3);
