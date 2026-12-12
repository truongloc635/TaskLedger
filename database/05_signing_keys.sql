-- =====================================================================
-- 05_signing_keys.sql · A GĐ6: chữ ký hành động bằng khóa ký ECDSA P-256 của người dùng
-- Chạy SAU 01 đến 04. Database đã có sẵn thì chạy riêng file này bằng tài khoản root; không cần xóa
-- dữ liệu (chỉ THÊM cột, không đổi cột cũ).
-- =====================================================================
USE taskledger;

-- Khóa ký CÔNG KHAI của người dùng (JWK ECDSA P-256). Khóa ký BÍ MẬT nằm trong enc_private_key, bọc
-- chung với khóa ECDH bằng mật khẩu khóa: server giữ hộ nhưng không mở được, nên không ký thay được.
-- NULL: tài khoản chưa tạo khóa, hoặc tạo khóa trước GĐ6 (chưa ký được hành động).
ALTER TABLE users
  ADD COLUMN signing_public_key JSON NULL COMMENT 'Khóa ký công khai ECDSA P-256 dạng JWK (A GĐ6)'
  AFTER enc_private_key;

-- Chữ ký của người làm, lưu ngay trong dòng nhật ký (và nằm trong entry_hash, xem auditChain.js).
--   signature  64 byte (r ‖ s) dạng Base64 = 88 ký tự
--   signed_at  thời điểm trình duyệt ký, là một phần của câu được ký
-- NULL chỉ có ở các dòng ghi trước GĐ6. Từ GĐ6, server từ chối mọi hành động không có chữ ký hợp lệ.
-- UNIQUE: một chữ ký chỉ dùng được MỘT lần, kẻ bắt được chữ ký không đem ra nộp lại được.
-- (MySQL cho nhiều dòng cùng NULL trong cột UNIQUE, nên các dòng cũ không vướng.)
ALTER TABLE task_events
  ADD COLUMN signature  VARCHAR(100) NULL COMMENT 'Chữ ký ECDSA P-256 (Base64) của người làm' AFTER data_hash,
  ADD COLUMN signed_at  DATETIME(3)  NULL COMMENT 'Thời điểm ký, nằm trong câu được ký' AFTER signature,
  ADD UNIQUE KEY uq_task_events_signature (signature);
