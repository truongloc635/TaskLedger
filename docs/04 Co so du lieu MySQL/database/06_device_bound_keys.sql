-- =====================================================================
-- 06_device_bound_keys.sql · A GĐ9: khóa bí mật chỉ nằm trên thiết bị đã tạo khóa
-- Chạy SAU 01 đến 05.
--
-- Trước GĐ9: server giữ hộ khóa bí mật đã bọc bằng mật khẩu khóa (cột enc_private_key). Máy nào đăng
-- nhập đúng tài khoản cũng tải bản đó về, nhập đúng mật khẩu khóa là mở được: máy lạ vào được.
--
-- Từ GĐ9: bản bọc chỉ cất trong trình duyệt đã tạo khóa. Server chỉ giữ hai khóa CÔNG KHAI. Máy mới
-- không có gì để mở, nên không đọc được nhiệm vụ hay chat dù biết cả mật khẩu đăng nhập lẫn mật
-- khẩu khóa. Kẻ gian phải có CẢ thiết bị lẫn mật khẩu khóa.
-- Thêm một cái lợi: database bị lộ thì không còn bản bọc nào để ngồi dò mật khẩu khóa offline.
--
-- XÓA CỘT chứ không chỉ để NULL: cột còn đó thì sau này dễ có code vô tình ghi lại vào. Không còn cột
-- thì server không thể giữ khóa bí mật, kể cả do lỗi lập trình.
--
-- Lưu ý: chạy trên database đang có dữ liệu thì mọi tài khoản đã tạo khóa sẽ không mở khóa được nữa
-- (trình duyệt của họ chưa cất bản bọc). Bản dev nên chạy npm run db:reset để tạo lại từ đầu.
-- =====================================================================
USE taskledger;

ALTER TABLE users DROP COLUMN enc_private_key;
