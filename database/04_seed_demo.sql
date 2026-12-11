-- =====================================================================
-- 04_seed_demo.sql · Tài khoản mẫu cho máy demo (khớp bản mẫu giao diện)
--
-- CHỈ DÙNG CHO MÁY DEMO. Không chạy file này trên môi trường thật.
-- Mọi tài khoản có mật khẩu Matkhau@123 (đã băm Argon2id m=19456, t=2, p=1).
-- 2FA chưa bật: lần đăng nhập đầu, mỗi người tự quét QR và tạo khóa mã hóa (SC03).
-- Chưa ai có ví: ví sinh ngay trong trình duyệt ở bước tạo khóa (SC03), được bọc
-- chung với khóa mã hóa bằng passphrase, rồi tự liên kết và đăng ký lên contract
-- (M07 GĐ11-GĐ13, không dùng MetaMask).
-- Chạy lại nhiều lần không tạo trùng.
-- =====================================================================
SET NAMES utf8mb4;
USE taskledger;

INSERT INTO users
  (id, username, display_name, password_hash, must_change_password, role, clearance, wallet_address, status, lock_count)
VALUES
  ('11111111-1111-4111-8111-000000000001', 'admin', 'Quản trị hệ thống', '$argon2id$v=19$m=19456,t=2,p=1$h0Mdj6a+NLP4wObxMyMfRQ$NwD52ADfToDDwTbP7+2YS2WOjRfIRvaoNwEwcTI7Jng', FALSE, 'ADMIN', NULL, NULL, 'ACTIVE', 0),
  ('11111111-1111-4111-8111-000000000002', 'duc.tm', 'Trần Minh Đức', '$argon2id$v=19$m=19456,t=2,p=1$R3s8EBILCWsOJNs8MHzbAg$KKaZ0Bv7cnBCmOobXOir/tXQN458OYIhomjQSc9wF+4', FALSE, 'LEADER', 3, NULL, 'ACTIVE', 0),
  ('11111111-1111-4111-8111-000000000003', 'ha.lt', 'Lê Thu Hà', '$argon2id$v=19$m=19456,t=2,p=1$zhe5ziDQcKwLwX8lKW2N1w$DAwagFMJ1qgWeM/IQokzpw+UhVOCRjZqqLStADiXRNE', FALSE, 'LEADER', 2, NULL, 'ACTIVE', 0),
  ('11111111-1111-4111-8111-000000000004', 'an.nv', 'Nguyễn Văn An', '$argon2id$v=19$m=19456,t=2,p=1$/ONSJ46eSwFNUQXxKWjjYw$NcjiZ/Y6rWSdKkN8jIYMbfomMAX0XGJHxmzXyNOOHrU', FALSE, 'STAFF', 3, NULL, 'ACTIVE', 0),
  ('11111111-1111-4111-8111-000000000005', 'chi.pq', 'Phạm Quỳnh Chi', '$argon2id$v=19$m=19456,t=2,p=1$a5U1jiAUY0GPloO+BW8n8Q$/G9hFL8XiL4sMB/Igw//V3r1CWxglujWvrh+LTHEv74', FALSE, 'STAFF', 2, NULL, 'ACTIVE', 0),
  ('11111111-1111-4111-8111-000000000006', 'long.dh', 'Đỗ Hoàng Long', '$argon2id$v=19$m=19456,t=2,p=1$3VUCjNWmPKOjnMd0wt1hyQ$MJn8XtLe0OrStn1BwbniqkCHyUgTX9IuOBmukevXHm8', FALSE, 'STAFF', 1, NULL, 'ACTIVE', 0),
  ('11111111-1111-4111-8111-000000000007', 'linh.vk', 'Vũ Khánh Linh', '$argon2id$v=19$m=19456,t=2,p=1$UCm0ysNQKMZhS2O0qdHYSQ$53vWAM8s8LT6SQgsFtUH4hv5BuwwhQCZXm+mSsue9FU', FALSE, 'STAFF', 2, NULL, 'LOCKED', 3)
ON DUPLICATE KEY UPDATE id = id;
