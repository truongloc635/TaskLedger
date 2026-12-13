-- =====================================================================
-- 07_retired_user_keys.sql · A GĐ10: Quản trị viên cấp lại khóa khi người dùng mất thiết bị
-- Chạy SAU 01 đến 06. Chỉ THÊM bảng, chạy được trên database đã có dữ liệu.
--
-- Từ GĐ9 khóa bí mật chỉ nằm trên thiết bị đã tạo. Mất thiết bị (hay xóa dữ liệu trình duyệt) thì
-- người dùng không bao giờ mở được khóa nữa. "Cấp lại khóa" = bỏ hai khóa công khai đang dùng để người
-- dùng tạo cặp mới trên thiết bị mới. Nhiệm vụ cũ (bọc cho khóa cũ) không đọc được nữa: đó là cái giá
-- của việc server không giữ khóa bí mật.
--
-- Vì sao không xóa luôn khóa cũ mà phải cất vào bảng này: các dòng task_events cũ được KÝ bằng khóa ký
-- cũ. Tab "Kiểm tra toàn vẹn" kiểm lại chữ ký bằng khóa công khai của người làm. Chỉ còn khóa mới thì
-- mọi chữ ký cũ bị báo "chữ ký sai" dù không ai sửa gì. Giữ khóa cũ kèm thời điểm thôi dùng, thì mỗi
-- dòng nhật ký được kiểm bằng đúng khóa còn hiệu lực lúc ghi dòng đó (xem db/taskEvents.js).
-- =====================================================================
USE taskledger;

CREATE TABLE IF NOT EXISTS retired_user_keys (
  id                  BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id             CHAR(36)        NOT NULL,
  public_key          JSON            NOT NULL COMMENT 'Khóa mã hóa công khai ECDH P-256 đã thôi dùng (JWK)',
  signing_public_key  JSON            NULL     COMMENT 'Khóa ký công khai ECDSA P-256 đã thôi dùng (JWK); NULL nếu tạo trước GĐ6',
  retired_at          DATETIME(3)     NOT NULL COMMENT 'Từ thời điểm này khóa không còn hiệu lực',
  retired_by          CHAR(36)        NOT NULL COMMENT 'Quản trị viên đã cấp lại khóa',
  PRIMARY KEY (id),
  -- Không có khóa ngoại tới users, giống task_events.actor_id: đây là nhật ký chỉ-thêm, phải sống lâu
  -- hơn tài khoản. Có khóa ngoại thì không xóa được tài khoản nào từng được cấp lại khóa.
  KEY idx_retired_user_keys_user (user_id, retired_at)
) ENGINE=InnoDB;

-- Chỉ được ghi thêm: ai sửa khóa cũ (thay bằng khóa của mình) là "ký lại" được lịch sử dưới tên người
-- khác. Giống task_events: tài khoản ứng dụng chỉ có SELECT, INSERT; trigger chặn cả root.
CREATE TRIGGER retired_user_keys_no_update BEFORE UPDATE ON retired_user_keys FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'retired_user_keys chỉ được ghi thêm, không được sửa';
CREATE TRIGGER retired_user_keys_no_delete BEFORE DELETE ON retired_user_keys FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'retired_user_keys chỉ được ghi thêm, không được xóa';

GRANT SELECT, INSERT ON taskledger.retired_user_keys TO 'taskledger_app'@'%';
