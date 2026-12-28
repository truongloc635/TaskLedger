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
| 08_split_schemas.sql | GĐ2c microservice: dời bảng sang `taskledger_identity` và `taskledger_task`, bỏ khóa ngoại chéo sang `users`, tạo tài khoản `identity_app`, `task_app`, xóa `taskledger_app` và schema `taskledger` cũ. Giữ nguyên dữ liệu | Có |
| 09_replica.sql | A GĐ1 bản sao: bảng chỉ-thêm `replica_bundles` (sổ các gói bản sao đã đưa lên IPFS), quyền SELECT, INSERT cho `task_app`. Chỉ thêm bảng, chạy được trên database đã có dữ liệu | Có |

Sau khi chạy (Docker hay chạy tay), đặt mật khẩu thật cho hai tài khoản theo `.env`: `npm run db:password` (đọc `MYSQL_IDENTITY_PASSWORD`, `MYSQL_TASK_PASSWORD`).

## Mỗi service một schema (GĐ2c)

| Schema | Tài khoản | Bảng |
|---|---|---|
| `taskledger_identity` | `identity_app` | users, refresh_tokens, access_logs, security_events, ip_bans, retired_user_keys |
| `taskledger_task` | `task_app` | tasks, task_members, task_feedbacks, submissions, attachments, messages, task_events, task_event_chain_head, ws_tickets, replica_bundles |

Mỗi tài khoản chỉ có quyền trên schema của mình, nên code nhiệm vụ không JOIN sang `users` được nữa (MySQL từ chối, có test trong `server/test/pool.test.js`). Cần tên, vai trò, khóa của ai thì task-service hỏi identity-service. Khóa ngoại trỏ sang `users` bị bỏ; khóa ngoại trong cùng schema vẫn giữ.

File 01–07 vẫn tạo mọi bảng trong `taskledger` như cũ rồi 08 mới dời đi. Vì sao không viết lại 01–07: chúng là lịch sử đã chạy trên các database cũ; 08 là đường chuyển duy nhất, và chạy được cả trên database đang có dữ liệu:

```bash
docker exec -i -e MYSQL_PWD=<mật khẩu root> <tên container> mysql -uroot < database/08_split_schemas.sql
npm run db:password
```

Hai bản (bản chạy chung ở `main`, bản microservice) chạy song song trên một máy thì đặt `MYSQL_CONTAINER` và `MYSQL_PORT` khác nhau trong `.env` của mỗi bản (ví dụ bản microservice: `taskledger-ms-mysql`, cổng 3307).

## Cách 1: Docker (khuyến nghị)

Cần Docker Desktop (Windows, macOS) hoặc Docker Engine (Linux).

```bash
cp .env.example .env          # rồi sửa MYSQL_ROOT_PASSWORD
docker compose up -d
docker compose logs -f mysql  # chờ dòng "ready for connections" lần thứ hai
```

Lần đầu khởi động, MySQL tự chạy 9 file trên theo thứ tự tên (04 chỉ có tác dụng với dữ liệu mẫu). Các lần sau không chạy lại.
Muốn tạo lại từ đầu: `docker compose down -v` (xóa hết dữ liệu) rồi `docker compose up -d`.

Vào MySQL trong container:

```bash
npm run db:shell                 # identity_app, schema taskledger_identity
npm run db:shell -- --task       # task_app, schema taskledger_task
npm run db:shell -- --root       # root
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
mysql -u root -p < database/08_split_schemas.sql
```

Bật Event Scheduler để dọn dữ liệu tự động: thêm `event_scheduler=ON` vào mục `[mysqld]` của `my.cnf` (Windows: `my.ini`) rồi khởi động lại MySQL.
Có thể chạy các file bằng MySQL Workbench: File, Open SQL Script, rồi bấm nút tia sét.

## Kiểm tra sau khi chạy

```sql
SHOW TABLES FROM taskledger_identity;          -- 6 bảng
SHOW TABLES FROM taskledger_task;              -- 9 bảng
SELECT username, role, clearance FROM taskledger_identity.users;   -- 7 tài khoản nếu đã chạy seed
SHOW EVENTS FROM taskledger_identity;          -- 4 event
SHOW EVENTS FROM taskledger_task;              -- 1 event
SHOW GRANTS FOR 'identity_app'@'%';
SHOW GRANTS FOR 'task_app'@'%';
```

## Quy tắc khi viết code truy cập database (bắt buộc)

- Dùng thư viện `mysql2/promise` với **câu truy vấn tham số hóa** (`?`). Cấm ghép chuỗi SQL bằng dữ liệu người dùng.
  Ngoại lệ duy nhất: thư mục `server/src/task/present/ws/vulnerable/` của chế độ demo dễ bị tấn công (kịch bản A4).
- Mỗi phần kết nối bằng tài khoản của mình (`identity/infra/mysql/db.js`, `task/infra/mysql/db.js`), không dùng `root`.
- Đặt `timezone: 'Z'` trong cấu hình pool để thời gian luôn là UTC.
- Mọi chuyển trạng thái nhiệm vụ chạy trong một transaction.
- Thay đổi cấu trúc bảng: thêm file mới `09_...sql`; không sửa file đã chạy. Từ 08 trở đi bảng nằm ở `taskledger_identity` hoặc `taskledger_task`, ghi rõ tên schema. Báo cả nhóm.
