-- =====================================================================
-- A GĐ1 bản sao phi tập trung: sổ các gói bản sao đã đưa lên IPFS.
--
-- Mỗi dòng là một gói: đoạn nhật ký (from_event_id, last_event_id] cùng ảnh chụp các nhiệm vụ liên
-- quan, đã đưa lên IPFS với tên cid. Server đọc dòng mới nhất để biết gói sau phải nối vào đâu
-- (prevCid, prevEntryHash), follower hỏi dòng mới nhất qua GET /api/v1/replica/head.
--
-- Sổ này KHÔNG phải nơi giữ bằng chứng: bằng chứng là các gói đã nằm trên node của bên khác. Root sửa
-- sổ này thì gói sau sẽ không nối được vào gói follower đang giữ, và follower từ chối.
-- Như task_events: chỉ được ghi thêm (quyền INSERT, SELECT và trigger chặn sửa, xóa).
--
-- Chỉ thêm bảng, chạy được trên database đang có dữ liệu:
--   docker exec -i -e MYSQL_PWD=<mật khẩu root> <tên container> mysql -uroot < database/09_replica.sql
-- =====================================================================

CREATE TABLE IF NOT EXISTS taskledger_task.replica_bundles (
  seq              INT UNSIGNED     NOT NULL COMMENT 'Gói thứ mấy, đếm từ 1',
  cid              VARCHAR(100)     NOT NULL COMMENT 'Tên gói trên IPFS (CID v1) = hash nội dung',
  from_event_id    BIGINT UNSIGNED  NOT NULL COMMENT 'Dòng nhật ký đầu tiên trong gói',
  last_event_id    BIGINT UNSIGNED  NOT NULL COMMENT 'Dòng nhật ký cuối cùng trong gói',
  event_count      BIGINT UNSIGNED  NOT NULL COMMENT 'Tổng số dòng nhật ký tới last_event_id',
  last_entry_hash  CHAR(66)         NOT NULL COMMENT 'entry_hash của dòng last_event_id',
  bundle_sha256    CHAR(66)         NOT NULL COMMENT 'SHA-256 của đúng các byte đã đưa lên IPFS',
  size_bytes       INT UNSIGNED     NOT NULL,
  created_at       DATETIME(3)      NOT NULL,
  PRIMARY KEY (seq),
  UNIQUE KEY uq_replica_bundles_cid (cid),
  UNIQUE KEY uq_replica_bundles_last_event (last_event_id)
) ENGINE=InnoDB;

DROP TRIGGER IF EXISTS taskledger_task.replica_bundles_no_update;
DROP TRIGGER IF EXISTS taskledger_task.replica_bundles_no_delete;
CREATE TRIGGER taskledger_task.replica_bundles_no_update BEFORE UPDATE ON taskledger_task.replica_bundles FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'replica_bundles chỉ được ghi thêm, không được sửa';
CREATE TRIGGER taskledger_task.replica_bundles_no_delete BEFORE DELETE ON taskledger_task.replica_bundles FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'replica_bundles chỉ được ghi thêm, không được xóa';

GRANT SELECT, INSERT ON taskledger_task.replica_bundles TO 'task_app'@'%';
FLUSH PRIVILEGES;
