-- =====================================================================
-- TaskLedger · Hệ thống Quản lý Nhiệm vụ Bí mật Phi tập trung
-- 01_schema.sql · Tạo database và 14 bảng · MySQL 8.0 trở lên
--
-- Chạy tay:   mysql -u root -p < 01_schema.sql
-- Docker:     tự chạy khi container MySQL khởi động lần đầu (volume trống)
--
-- Quy ước:
--   * Mọi thời gian lưu theo UTC, kiểu DATETIME(3) (chính xác tới mili giây).
--   * Cột tiền tố enc_ là bản mã JSON { "ct": "<base64>", "iv": "<base64>" }
--     (có thêm "ephPub" nếu là ECIES). Server không giải mã được các cột này.
--   * Hash lưu dạng "0x" + 64 ký tự hex (CHAR(66)), giống trên blockchain.
--   * Khóa chính dạng UUID v4 CHAR(36). Riêng tasks.id do trình duyệt sinh.
-- =====================================================================

SET NAMES utf8mb4;

CREATE DATABASE IF NOT EXISTS taskledger
  CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
USE taskledger;

-- ---------------------------------------------------------------------
-- 1. users: tài khoản, 2FA, khóa mã hóa, ví, trạng thái khóa
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
  id                    CHAR(36)      NOT NULL,
  username              VARCHAR(32)   NOT NULL,
  display_name          VARCHAR(100)  NOT NULL,
  password_hash         VARCHAR(255)  NOT NULL COMMENT 'Argon2id, dạng chuỗi $argon2id$...',
  must_change_password  BOOLEAN       NOT NULL DEFAULT TRUE,
  role                  ENUM('ADMIN','LEADER','STAFF') NOT NULL,
  clearance             TINYINT       NULL COMMENT '1 Mật, 2 Tối mật, 3 Tuyệt mật; NULL với ADMIN',
  totp_secret_enc       VARCHAR(255)  NULL COMMENT 'Bí mật TOTP mã hóa AES-256-GCM bằng TOTP_ENC_KEY',
  totp_enabled          BOOLEAN       NOT NULL DEFAULT FALSE,
  totp_last_step        BIGINT        NULL COMMENT 'Chu kỳ TOTP đã dùng gần nhất, chống dùng lại mã',
  wallet_address        CHAR(42)      NULL COMMENT 'Chữ thường, dạng 0x...',
  public_key            JSON          NULL COMMENT 'Khóa công khai ECDH P-256 dạng JWK',
  enc_private_key       JSON          NULL COMMENT '{ ct, iv, salt, iterations } bọc bằng mật khẩu khóa',
  failed_login_count    TINYINT       NOT NULL DEFAULT 0,
  lock_until            DATETIME(3)   NULL,
  lock_count            TINYINT       NOT NULL DEFAULT 0,
  status                ENUM('ACTIVE','LOCKED','DISABLED') NOT NULL DEFAULT 'ACTIVE',
  last_login_at         DATETIME(3)   NULL,
  created_at            DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at            DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_users_username (username),
  UNIQUE KEY uq_users_wallet (wallet_address),
  CONSTRAINT chk_users_clearance CHECK (
    (role = 'ADMIN' AND clearance IS NULL) OR (role <> 'ADMIN' AND clearance BETWEEN 1 AND 3))
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- 2. tasks: nhiệm vụ (form giao đã mã hóa, trạng thái, hash)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS tasks (
  id                 CHAR(36)      NOT NULL COMMENT 'UUID v4 do trình duyệt Lãnh đạo sinh',
  chain_task_id      INT UNSIGNED  NULL COMMENT 'ID do contract cấp; NULL khi chưa xác nhận giao dịch',
  leader_id          CHAR(36)      NOT NULL,
  submitter_id       CHAR(36)      NOT NULL COMMENT 'Người nộp, phải nằm trong task_members',
  classification     TINYINT       NOT NULL,
  enc_title          JSON          NOT NULL,
  enc_description    JSON          NOT NULL,
  form_hash          CHAR(66)      NOT NULL,
  leader_key_wrap    JSON          NOT NULL COMMENT 'Khóa nhiệm vụ bọc cho Lãnh đạo { ct, iv, ephPub }',
  deadline           DATETIME(3)   NOT NULL,
  status             ENUM('PENDING_CHAIN','ASSIGNED','IN_PROGRESS','SUBMITTED','COMPLETED','CANCELLED')
                     NOT NULL DEFAULT 'PENDING_CHAIN',
  has_feedback       BOOLEAN       NOT NULL DEFAULT FALSE,
  rework_count       INT UNSIGNED  NOT NULL DEFAULT 0,
  enc_cancel_reason  JSON          NULL,
  chat_digest        CHAR(66)      NULL COMMENT 'Dấu vân tay chat, ghi khi nhiệm vụ kết thúc',
  chat_count         INT UNSIGNED  NULL COMMENT 'Số tin đã xóa khi kết thúc',
  overdue_notified   BOOLEAN       NOT NULL DEFAULT FALSE,
  created_at         DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at         DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  closed_at          DATETIME(3)   NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_tasks_chain_id (chain_task_id),
  KEY idx_tasks_leader_status (leader_id, status),
  KEY idx_tasks_status_deadline (status, deadline),
  CONSTRAINT fk_tasks_leader    FOREIGN KEY (leader_id)    REFERENCES users (id),
  CONSTRAINT fk_tasks_submitter FOREIGN KEY (submitter_id) REFERENCES users (id),
  CONSTRAINT chk_tasks_class CHECK (classification BETWEEN 1 AND 3)
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- 3. task_members: thành viên của nhiệm vụ và khóa nhiệm vụ bọc cho từng người
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS task_members (
  task_id    CHAR(36)    NOT NULL,
  user_id    CHAR(36)    NOT NULL,
  key_wrap   JSON        NOT NULL COMMENT '{ ct, iv, ephPub }',
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (task_id, user_id),
  KEY idx_members_user (user_id),
  CONSTRAINT fk_members_task FOREIGN KEY (task_id) REFERENCES tasks (id) ON DELETE CASCADE,
  CONSTRAINT fk_members_user FOREIGN KEY (user_id) REFERENCES users (id)
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- 4. task_feedbacks: phản hồi "không thực hiện được"
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS task_feedbacks (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  task_id     CHAR(36)    NOT NULL,
  user_id     CHAR(36)    NOT NULL,
  enc_reason  JSON        NOT NULL,
  reason_hash CHAR(66)    NOT NULL,
  tx_hash     CHAR(66)    NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_feedbacks_task (task_id, created_at),
  CONSTRAINT fk_feedbacks_task FOREIGN KEY (task_id) REFERENCES tasks (id) ON DELETE CASCADE,
  CONSTRAINT fk_feedbacks_user FOREIGN KEY (user_id) REFERENCES users (id)
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- 5. submissions: các phiên bản form nộp (không bao giờ ghi đè, BR-05)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS submissions (
  id            CHAR(36)     NOT NULL,
  task_id       CHAR(36)     NOT NULL,
  version       INT UNSIGNED NOT NULL,
  submitter_id  CHAR(36)     NOT NULL,
  enc_content   JSON         NOT NULL COMMENT 'ECIES tới khóa công khai của Lãnh đạo { ct, iv, ephPub }',
  content_hash  CHAR(66)     NOT NULL,
  tx_hash       CHAR(66)     NULL,
  created_at    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_submissions_version (task_id, version),
  CONSTRAINT fk_submissions_task FOREIGN KEY (task_id)      REFERENCES tasks (id) ON DELETE CASCADE,
  CONSTRAINT fk_submissions_user FOREIGN KEY (submitter_id) REFERENCES users (id)
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- 6. attachments: file đính kèm (nội dung là bản mã, nằm trên đĩa)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS attachments (
  id             CHAR(36)     NOT NULL,
  owner_id       CHAR(36)     NOT NULL,
  task_id        CHAR(36)     NULL COMMENT 'Gắn khi nhiệm vụ được tạo',
  submission_id  CHAR(36)     NULL COMMENT 'Gắn khi bài nộp được tạo',
  purpose        ENUM('TASK_FORM','SUBMISSION') NOT NULL,
  storage_key    CHAR(64)     NOT NULL COMMENT 'Tên file ngẫu nhiên 32 byte hex, ngoài thư mục web',
  enc_meta       JSON         NOT NULL COMMENT 'Tên gốc, kiểu MIME, khóa file (đã mã hóa)',
  size_bytes     INT UNSIGNED NOT NULL,
  sha256         CHAR(66)     NOT NULL,
  created_at     DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_attachments_storage (storage_key),
  KEY idx_attachments_task (task_id),
  CONSTRAINT fk_att_owner      FOREIGN KEY (owner_id)      REFERENCES users (id),
  CONSTRAINT fk_att_task       FOREIGN KEY (task_id)       REFERENCES tasks (id) ON DELETE CASCADE,
  CONSTRAINT fk_att_submission FOREIGN KEY (submission_id) REFERENCES submissions (id) ON DELETE CASCADE,
  CONSTRAINT chk_att_size CHECK (size_bytes <= 10485776)
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- 7. messages: tin nhắn chat (bản mã). Xóa toàn bộ khi nhiệm vụ kết thúc.
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS messages (
  id          CHAR(36)    NOT NULL COMMENT 'UUID do client sinh, chống trùng',
  task_id     CHAR(36)    NOT NULL,
  sender_id   CHAR(36)    NOT NULL COMMENT 'Server đóng dấu từ phiên, không lấy từ client',
  ts          BIGINT      NOT NULL COMMENT 'Thời điểm client gửi (ms), nằm trong AAD',
  nonce       CHAR(24)    NOT NULL,
  ct          TEXT        NOT NULL,
  iv          CHAR(16)    NOT NULL,
  kind        ENUM('USER','SYSTEM') NOT NULL DEFAULT 'USER',
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_messages_task_time (task_id, created_at, id),
  CONSTRAINT fk_messages_task   FOREIGN KEY (task_id)   REFERENCES tasks (id) ON DELETE CASCADE,
  CONSTRAINT fk_messages_sender FOREIGN KEY (sender_id) REFERENCES users (id)
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- 8. chain_events: sự kiện TaskEvent đã áp dụng vào database (chống áp dụng 2 lần)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS chain_events (
  tx_hash       CHAR(66)     NOT NULL,
  task_id       CHAR(36)     NOT NULL,
  action        ENUM('Create','Accept','Feedback','Submit','Rework','Complete','Cancel') NOT NULL,
  actor_wallet  CHAR(42)     NOT NULL,
  data_hash     CHAR(66)     NOT NULL,
  block_number  BIGINT UNSIGNED NOT NULL,
  block_time    DATETIME(3)  NOT NULL,
  applied_at    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (tx_hash),
  KEY idx_chain_events_task (task_id, block_number),
  CONSTRAINT fk_chain_events_task FOREIGN KEY (task_id) REFERENCES tasks (id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- 9. access_logs: nhật ký truy cập. Ứng dụng chỉ được INSERT và SELECT (xem 02_app_user.sql)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS access_logs (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id     CHAR(36)     NULL COMMENT 'Không đặt khóa ngoại để giữ log của tên đăng nhập không tồn tại',
  username    VARCHAR(64)  NOT NULL,
  event       ENUM('LOGIN_SUCCESS','LOGIN_FAIL','TOTP_FAIL','ACCOUNT_LOCKED','ACCOUNT_PERM_LOCKED',
                   'LOGOUT','PASSWORD_CHANGED','WALLET_LINKED','TASK_OPENED','SUBMISSION_OPENED',
                   'ADMIN_USER_CHANGED','ADMIN_UNLOCK','DEMO_MODE_CHANGED') NOT NULL,
  target      VARCHAR(200) NULL,
  ip          VARCHAR(45)  NOT NULL,
  user_agent  VARCHAR(255) NULL,
  created_at  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_access_time (created_at),
  KEY idx_access_user_time (user_id, created_at),
  KEY idx_access_event_time (event, created_at)
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- 10. security_events: cảnh báo an ninh WebSocket (chỉ siêu dữ liệu, không có nội dung tin)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS security_events (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  type        ENUM('BAD_ORIGIN','BAD_TICKET','CONN_LIMIT','OVERSIZE','RATE_LIMIT','INVALID_JSON',
                   'SCHEMA_INVALID','TYPE_NOT_ALLOWED','SPOOF_FIELD','REPLAY','ROOM_FORBIDDEN',
                   'SQLI_PATTERN','IDLE_TIMEOUT','CLIENT_XSS_REPORT','IP_BANNED') NOT NULL,
  severity    ENUM('LOW','MEDIUM','HIGH') NOT NULL,
  mode        ENUM('VULNERABLE','SECURE') NOT NULL,
  ip          VARCHAR(45)  NOT NULL,
  user_id     CHAR(36)     NULL,
  conn_id     CHAR(36)     NULL,
  detail      JSON         NULL COMMENT 'Kích thước, type, trường sai; không chứa nội dung tin',
  action      ENUM('LOGGED','DROPPED','CLOSED','BANNED') NOT NULL,
  created_at  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_sec_time (created_at),
  KEY idx_sec_type_time (type, created_at)
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- 11. refresh_tokens: phiên đăng nhập, xoay vòng, phát hiện dùng lại
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS refresh_tokens (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id     CHAR(36)    NOT NULL,
  family_id   CHAR(36)    NOT NULL COMMENT 'Chuỗi token sinh ra từ cùng một lần đăng nhập',
  token_hash  CHAR(64)    NOT NULL COMMENT 'SHA-256 hex của token',
  expires_at  DATETIME(3) NOT NULL,
  revoked_at  DATETIME(3) NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_refresh_hash (token_hash),
  KEY idx_refresh_user (user_id),
  KEY idx_refresh_family (family_id),
  CONSTRAINT fk_refresh_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- 12. ws_tickets: vé vào WebSocket, dùng 1 lần, sống 30 giây
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ws_tickets (
  ticket_hash CHAR(64)    NOT NULL,
  user_id     CHAR(36)    NOT NULL,
  ip          VARCHAR(45) NOT NULL,
  expires_at  DATETIME(3) NOT NULL,
  used_at     DATETIME(3) NULL,
  PRIMARY KEY (ticket_hash),
  KEY idx_tickets_expires (expires_at),
  CONSTRAINT fk_tickets_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- 13. wallet_nonces: nonce liên kết ví, dùng 1 lần, sống 5 phút
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS wallet_nonces (
  nonce       CHAR(32)    NOT NULL,
  user_id     CHAR(36)    NOT NULL,
  expires_at  DATETIME(3) NOT NULL,
  used_at     DATETIME(3) NULL,
  PRIMARY KEY (nonce),
  KEY idx_nonces_expires (expires_at),
  CONSTRAINT fk_nonces_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- 14. ip_bans: IP bị chặn tự động
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ip_bans (
  ip          VARCHAR(45)  NOT NULL,
  reason      VARCHAR(200) NOT NULL,
  banned_until DATETIME(3) NOT NULL,
  created_at  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (ip),
  KEY idx_bans_until (banned_until)
) ENGINE=InnoDB;
