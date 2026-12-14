# Cơ sở dữ liệu TaskLedger (MySQL 8)

| File | Nội dung | Bắt buộc |
|---|---|---|
| 01_schema.sql | Tạo database `taskledger` và 14 bảng | Có |
| 02_app_user.sql | Tạo tài khoản `taskledger_app` với quyền tối thiểu | Có |
| 03_events.sql | Event tự dọn dữ liệu hết hạn (thay cho TTL) | Có |
| 04_seed_demo.sql | 7 tài khoản mẫu, mật khẩu `Matkhau@123` | Chỉ máy demo |
| 05_signing_keys.sql | A GĐ6: cột khóa ký và chữ ký hành động (chỉ thêm cột, chạy được trên database đã có dữ liệu) | Có |
| 06_device_bound_keys.sql | A GĐ9: xóa cột `enc_private_key`, khóa bí mật chỉ nằm trên thiết bị. Chạy trên database có dữ liệu thì tài khoản cũ không mở khóa được nữa, nên `npm run db:reset` | Có |
| 07_retired_user_keys.sql | A GĐ10: bảng chỉ-thêm cất khóa công khai đã thôi dùng khi Quản trị viên cấp lại khóa, để chữ ký cũ vẫn kiểm được (chỉ thêm bảng) | Có |

Trước khi chạy, mở `02_app_user.sql` đổi mật khẩu `Doi_Mat_Khau_Nay@2026`, rồi ghi cùng mật khẩu vào `MYSQL_PASSWORD` trong `.env`.

## Cách 1: Docker (khuyến nghị)

Cần Docker Desktop (Windows, macOS) hoặc Docker Engine (Linux).

```bash
cp .env.example .env          # rồi sửa MYSQL_ROOT_PASSWORD
docker compose up -d
docker compose logs -f mysql  # chờ dòng "ready for connections" lần thứ hai
```

Lần đầu khởi động, MySQL tự chạy 7 file trên theo thứ tự tên (04 chỉ có tác dụng với dữ liệu mẫu). Các lần sau không chạy lại.
Muốn tạo lại từ đầu: `docker compose down -v` (xóa hết dữ liệu) rồi `docker compose up -d`.

Vào MySQL trong container:

```bash
docker exec -it taskledger-mysql mysql -u root -p taskledger
```

## Cách 2: Chạy tay trên MySQL đã cài sẵn

Cần MySQL 8.0.16 trở lên (cần CHECK constraint và kiểu JSON). XAMPP dùng MariaDB nên **không dùng được** file này.

```bash
mysql -u root -p < database/01_schema.sql
mysql -u root -p < database/02_app_user.sql
mysql -u root -p < database/03_events.sql
mysql -u root -p < database/04_seed_demo.sql    # chỉ máy demo
mysql -u root -p < database/05_signing_keys.sql
mysql -u root -p < database/06_device_bound_keys.sql
mysql -u root -p < database/07_retired_user_keys.sql
```

Bật Event Scheduler để dọn dữ liệu tự động: thêm `event_scheduler=ON` vào mục `[mysqld]` của `my.cnf` (Windows: `my.ini`) rồi khởi động lại MySQL.
Có thể chạy các file bằng MySQL Workbench: File, Open SQL Script, rồi bấm nút tia sét.

## Kiểm tra sau khi chạy

```sql
USE taskledger;
SHOW TABLES;                                   -- 14 bảng
SELECT username, role, clearance FROM users;   -- 7 tài khoản nếu đã chạy seed
SHOW EVENTS;                                   -- 6 event
SHOW GRANTS FOR 'taskledger_app'@'%';
```

## Quy tắc khi viết code truy cập database (bắt buộc)

- Dùng thư viện `mysql2/promise` với **câu truy vấn tham số hóa** (`?`). Cấm ghép chuỗi SQL bằng dữ liệu người dùng.
  Ngoại lệ duy nhất: thư mục `server/src/task/present/ws/vulnerable/` của chế độ demo dễ bị tấn công (kịch bản A4).
- Kết nối bằng tài khoản `taskledger_app`, không dùng `root`.
- Đặt `timezone: 'Z'` trong cấu hình pool để thời gian luôn là UTC.
- Mọi chuyển trạng thái nhiệm vụ chạy trong một transaction.
- Thay đổi cấu trúc bảng: thêm file mới `06_...sql`, `07_...sql`; không sửa file đã chạy. Báo cả nhóm.
