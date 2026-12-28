# TaskLedger

Hệ thống Quản lý Nhiệm vụ Bí mật, **bản tập trung**: Node.js, React, MySQL 8, chat WebSocket mã hóa đầu-cuối. Đồ án môn học, kèm đề bài 20 (phát hiện và phòng chống tấn công WebSocket).

Bản đầu của đồ án dùng blockchain (Hardhat, smart contract) làm sổ ghi lịch sử nhiệm vụ. Bản hiện tại bỏ blockchain khỏi luồng nghiệp vụ: lịch sử nằm trong bảng nhật ký `task_events` của MySQL, được bảo vệ bằng chuỗi hash, chữ ký của người làm và biên nhận do server ký (mục 5); lý do ở `docs/05 Thiet ke ban tap trung.md`. Bản blockchain cũ vẫn xem được ở tag `v1-blockchain`.

Server chia thành các service identity, task, ledger sau một gateway (`docs/06`). Chain Anvil quay lại nhưng **chỉ làm nhân chứng**: đầu chuỗi nhật ký được neo lên contract chỉ-thêm. Nhật ký được đóng gói lên mạng IPFS riêng để node follower của bên khác giữ bản sao, dựng lại được máy chủ khi mất dữ liệu (`docs/09`). Sơ đồ toàn hệ thống: `docs/08 So do kien truc.md`. Bản chạy thật: https://taskledger.tech (`docs/07`).

Sau khi cài xong, trang https://localhost:5173/kiem-tra hiện 3 dòng kiểm tra (server, MySQL, mã hóa trình duyệt); đủ 3 dòng OK là môi trường đã sẵn sàng.

## 1. Cài công cụ (mỗi máy một lần)

| Công cụ | Phiên bản                                 | Windows                                                                                                  | macOS                                           | Linux (Ubuntu)                                                                                       |
| ------- | ----------------------------------------- | -------------------------------------------------------------------------------------------------------- | ----------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Node.js | 24 LTS                                    | `winget install CoreyButler.NVMforWindows`, mở PowerShell mới: `nvm install 24` rồi `nvm use 24`         | `brew install nvm`, rồi `nvm install 24`        | Cài nvm (github.com/nvm-sh/nvm), rồi `nvm install 24`                                                |
| Git     | bất kỳ                                    | `winget install Git.Git`                                                                                 | `xcode-select --install`                        | `sudo apt install git`                                                                               |
| Docker  | Docker Desktop hoặc Engine, có Compose v2 | Chạy `wsl --install` (khởi động lại máy), rồi `winget install Docker.DockerDesktop` và mở Docker Desktop | `brew install --cask docker`, mở Docker Desktop | Theo docs.docker.com/engine/install, rồi `sudo usermod -aG docker $USER` và đăng xuất, đăng nhập lại |
| mkcert  | bất kỳ                                    | `winget install FiloSottile.mkcert` (hoặc `choco install mkcert`)                                        | `brew install mkcert nss`                       | `sudo apt install libnss3-tools mkcert`                                                              |
| VS Code | khuyến nghị                               | `winget install Microsoft.VisualStudioCode`                                                              | `brew install --cask visual-studio-code`        | code.visualstudio.com                                                                                |

Mở VS Code ở thư mục dự án, chọn "Install" khi được gợi ý cài các tiện ích khuyến nghị (ESLint, Prettier, Docker, MySQL).

Kiểm tra máy đã đủ công cụ: `node scripts/check-env.mjs`.

## 2. Tạo repo Git cho nhóm

Trưởng nhóm làm một lần:

```bash
git init -b main
git add .
git commit -m "M01: khởi tạo dự án từ bộ khung"
# tạo repo PRIVATE trên GitHub, rồi:
git remote add origin <địa chỉ repo>
git push -u origin main
```

Các thành viên khác: `git clone <địa chỉ repo>`. File `.env` và `certs/` không lên Git; mỗi máy tự sinh ở bước 3.

## 3. Cài đặt bằng một lệnh

| Hệ điều hành      | Lệnh                                                                                               |
| ----------------- | -------------------------------------------------------------------------------------------------- |
| Windows           | Bấm đúp `setup.cmd`, hoặc trong PowerShell: `powershell -ExecutionPolicy Bypass -File .\setup.ps1` |
| macOS, Linux, WSL | `bash setup.sh`                                                                                    |

Script làm lần lượt 6 bước, chạy lại nhiều lần không sao:

1. Kiểm tra công cụ và các cổng 3306, 8443, 5173.
2. Tạo `.env` với mật khẩu MySQL, JWT_SECRET, TOTP_ENC_KEY sinh ngẫu nhiên riêng cho máy này.
3. `npm install` cho cả 4 workspace (`shared`, `server`, `client`, `attacks`).
4. Tạo chứng chỉ HTTPS cho localhost bằng mkcert (cần cho cookie Secure và WSS).
5. Khởi động MySQL 8 bằng Docker; lần đầu MySQL tự chạy 5 file trong `database/`.
6. Đặt mật khẩu thật (trong `.env`) cho tài khoản MySQL `taskledger_app`.

### Không dùng Docker (tự cài MySQL 8.0.16 trở lên)

Chạy `bash setup.sh --no-docker` hoặc `.\setup.ps1 -NoDocker`, rồi tự chạy SQL bằng tài khoản root:

```bash
mysql -u root -p < database/01_schema.sql
mysql -u root -p < database/02_app_user.sql
mysql -u root -p < database/03_events.sql
mysql -u root -p < database/04_seed_demo.sql     # chỉ máy demo; máy khác dùng npm run seed:admin
mysql -u root -p < database/05_signing_keys.sql
mysql -u root -p < database/06_device_bound_keys.sql
mysql -u root -p < database/07_retired_user_keys.sql
mysql -u root -p -e "ALTER USER 'taskledger_app'@'%' IDENTIFIED BY '<MYSQL_PASSWORD trong .env>'"
```

Bật `event_scheduler=ON` trong `my.cnf` (Windows: `my.ini`). XAMPP dùng MariaDB nên không chạy được bộ SQL này.

## 4. Chạy hằng ngày

```bash
npm run db:up     # nếu MySQL chưa chạy (Docker Desktop phải đang mở)
npm run dev       # server và client trong cùng một cửa sổ
```

Kiểm tra nhanh bằng dòng lệnh: `curl -k https://localhost:8443/api/v1/health` phải trả `"ok":true,"db":true`.

Ngoài ra có hai cách chạy theo service: `npm run dev:services` (gateway + 3 service, mỗi phần một tiến trình) và `npm run services:up` (cả hệ trong docker, giao diện ở https://localhost:8443). Xem `docs/06 Kien truc microservice.md`.

Mở https://localhost:5173. Tài khoản đăng nhập web của dữ liệu mẫu đều có mật khẩu `Matkhau@123`. Lần đăng nhập đầu, mỗi người quét QR bằng Google Authenticator, rồi đặt mật khẩu khóa (từ 12 ký tự). Ở bước này trình duyệt sinh hai cặp khóa: khóa mã hóa (ECDH) và khóa ký (ECDSA), bọc chung bằng mật khẩu khóa. Không cần cài ví hay tiện ích nào.

## 5. Bảo vệ lịch sử nhiệm vụ

Mỗi hành động (giao, nhận, phản hồi, nộp, làm lại, hoàn thành, hủy) ghi một dòng vào bảng `task_events`. Bốn lớp, mỗi lớp chặn một kiểu gian lận:

| Lớp                    | Chặn được                                                                            | Ở đâu                                                                                            |
| ---------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| Quyền MySQL và trigger | Tài khoản ứng dụng chỉ INSERT, SELECT; trigger từ chối UPDATE, DELETE kể cả của root | `database/01_schema.sql`, `02_app_user.sql`                                                      |
| Chuỗi hash             | Sửa, xóa, chèn một dòng: chuỗi đứt đúng chỗ đó                                       | `shared/src/auditChain.js`, `GET /api/v1/admin/task-events/verify`                               |
| Chữ ký người làm       | Server (hay kẻ chiếm server) tự ghi một hành động dưới tên người khác                | `shared/src/actionSignature.js`, `server/src/task/domain/actionSignature.js`                     |
| Biên nhận và mốc neo   | Người có root sửa một dòng rồi tính lại cả chuỗi cho liền                            | `server/src/task/application/auditService.js`, tab "Kiểm tra toàn vẹn", trang "Toàn vẹn nhật ký" |

- **Biên nhận**: mỗi hành động thành công, server trả một biên nhận có chữ ký server. Trình duyệt cất lại; tab "Kiểm tra toàn vẹn" ở trang nhiệm vụ so biên nhận với nhật ký.
- **Mốc neo**: Quản trị viên xuất định kỳ (`npm run anchor:export`, hoặc nút trên trang "Toàn vẹn nhật ký") và **cất file ngoài máy chủ**. Kiểm lại bằng `npm run anchor:verify -- <file>`.
- **Neo lên chain (GĐ3 microservice)**: server tự ghi đầu chuỗi lên contract `AnchorRegistry` trên chain Anvil mỗi 10 phút (`LEDGER_ANCHOR_INTERVAL_MINUTES`), contract chỉ cho thêm. Trang "Toàn vẹn nhật ký" có nút "Neo ngay" và "Kiểm với chain". Xem `server/src/ledger/README.md`.
- **Khóa ký của server** là file `server/keys/server-signing-key.pem`, tự sinh ở lần chạy đầu, không nằm trong MySQL và không lên Git. Mất file thì server sinh khóa mới và trình duyệt sẽ báo "khóa server đã đổi".

## 6. Lệnh thường dùng

| Lệnh                                                      | Việc                                                                                                                         |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `npm run dev`                                             | Chạy toàn bộ hệ thống                                                                                                        |
| `npm run dev:services`                                    | Chạy bản tách service (GĐ2): gateway HTTPS + identity, task, ledger mỗi phần một tiến trình (`server/src/gateway/README.md`) |
| `npm run services:up` / `services:down` / `services:logs` | Chạy cả hệ trong docker (GĐ4): MySQL, Anvil, identity, task, ledger, gateway (`docs/06 Kien truc microservice.md`)           |
| `npm run deploy:up` / `deploy:down` / `deploy:logs`       | Như services nhưng thêm Caddy (HTTPS thật) đứng trước gateway, dùng trên VPS (`docs/07 Deploy VPS.md`)                       |
| `npm run doctor`                                          | Kiểm tra công cụ và cổng                                                                                                     |
| `npm run db:up` / `db:down`                               | Bật, tắt MySQL và chain Anvil                                                                                                |
| `npm run db:reset`                                        | Xóa sạch database và tạo lại từ 5 file SQL (mất hết dữ liệu)                                                                 |
| `npm run db:shell`                                        | Vào MySQL bằng `identity_app` (thêm `-- --task` để vào bằng `task_app`, `-- --root` để vào bằng root)                        |
| `npm run db:password`                                     | Đặt lại mật khẩu `identity_app`, `task_app` theo `.env`                                                                      |
| `npm run seed:admin`                                      | Tạo tài khoản `admin` từ `SEED_ADMIN_PASSWORD` khi không nạp dữ liệu mẫu; chạy lại không tạo trùng                           |
| `npm run anchor:export`                                   | Xuất mốc neo của chuỗi nhật ký ra `anchors/` (đổi thư mục: `-- <thư mục>`)                                                   |
| `npm run anchor:verify -- <file>`                         | So một mốc neo cũ với database; mã thoát 1 nếu không khớp                                                                    |
| `npm run contracts:build`                                 | Biên dịch lại contract `AnchorRegistry` sau khi sửa `contracts/src/`                                                         |
| `npm run certs`                                           | Tạo lại chứng chỉ HTTPS                                                                                                      |
| `npm test`                                                | Chạy test mọi workspace                                                                                                      |
| `npm run lint` / `npm run format`                         | Kiểm tra, định dạng mã                                                                                                       |
| `npm run attack -- A4`                                    | Chạy kịch bản tấn công (gói M10)                                                                                             |

## 7. Cấu trúc thư mục

| Thư mục      | Nội dung                                                                                                                                                                                                                            | Gói phụ trách      |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| `database/`  | 5 file SQL, README cách chạy                                                                                                                                                                                                        | M01, A GĐ5–GĐ6     |
| `shared/`    | Dùng chung server và trình duyệt: canonicalJson, sha256Hex, hằng số, hash nhiệm vụ, máy trạng thái `taskStateMachine.js`, chuỗi hash `auditChain.js`, câu được ký `actionSignature.js` và `serverReceipts.js`, schema tin WebSocket | M01, M08, A        |
| `server/`    | Express + ws, HTTPS cổng 8443: xác thực và quản trị tài khoản (`server/src/identity/README.md`), API nhiệm vụ, biên nhận, mốc neo (`server/src/task/README.md`), WebSocket chat (`server/src/task/present/ws/README.md`)            | M02, M05, M08, M09 |
| `contracts/` | Contract `AnchorRegistry` (sổ mốc neo chỉ-thêm) và bản build (`contracts/README.md`)                                                                                                                                                | A GĐ3              |
| `client/`    | React + Vite cổng 5173: các màn hình SC01–SC16 (`client/README.md`), thư viện mã hóa và ký (`client/src/crypto/README.md`), trang kiểm tra cài đặt `/kiem-tra`                                                                      | M06, M07           |
| `attacks/`   | Khung chạy kịch bản, chặn đích ngoài localhost, ghi CSV                                                                                                                                                                             | M10                |
| `scripts/`   | Script cài đặt và tiện ích                                                                                                                                                                                                          | M01                |
| `docs/`      | Tài liệu thiết kế, hướng dẫn phân công, 11 tài liệu gói việc, thiết kế bản tập trung                                                                                                                                                |                    |

Mỗi thư mục con có `README.md` ghi gói nào làm phần đó.

## 8. Quy tắc làm việc

- Làm trên nhánh `feature/<mã gói>-<mô tả>`, commit bắt đầu bằng mã gói (`M05: thêm POST /tasks`), mở Pull Request vào `main`, có một người duyệt.
- **SQL luôn tham số hóa** (`?`). ESLint báo lỗi khi ghép SQL bằng template string; ngoại lệ duy nhất là `server/src/task/present/ws/vulnerable/`.
- **Không commit bí mật**: `.env`, `certs/`, khóa riêng. `.gitignore` đã chặn sẵn.
- Không đổi công thức trong `shared/src/` (hash, câu được ký) mà không tăng số phiên bản `v`: dữ liệu cũ phải còn kiểm được.
- Đổi cấu trúc database: thêm file `database/06_...sql` (không sửa file đã chạy), báo cả nhóm.
- Đổi giao diện giữa các gói (API, schema tin nhắn): báo cả nhóm trước khi merge.

## 9. Lỗi thường gặp

| Hiện tượng                                        | Cách xử lý                                                                                                                     |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `Cổng 3306 đang bị dùng`                          | Tắt XAMPP hoặc MySQL cài sẵn, hoặc đổi cổng ở `docker-compose.yml` và `MYSQL_PORT`                                             |
| `Docker: đã cài nhưng chưa chạy`                  | Mở Docker Desktop, chờ biểu tượng chuyển xanh                                                                                  |
| Trang kiểm tra: MySQL LỖI                         | `npm run db:up`, rồi `npm run db:password`                                                                                     |
| `Access denied for user 'taskledger_app'`         | `npm run db:password`                                                                                                          |
| Trình duyệt báo kết nối không an toàn             | `npm run certs -- --force`, đóng hết cửa sổ trình duyệt rồi mở lại                                                             |
| Mã 2FA luôn báo sai                               | Đồng hồ máy tính lệch giờ: Cài đặt, Thời gian, bật đặt giờ tự động rồi bấm Đồng bộ ngay                                        |
| Thao tác báo "Chữ ký đã quá hạn"                  | Đồng hồ máy lệch quá 5 phút so với server: bật đặt giờ tự động rồi thử lại                                                     |
| Thao tác báo "Chưa mở khóa ký"                    | Tải lại trang rồi nhập mật khẩu khóa (khóa chỉ nằm trong bộ nhớ của tab)                                                       |
| Màn mở khóa báo "Thiết bị này không có khóa"      | Khóa chỉ nằm trên trình duyệt đã tạo khóa (GĐ9). Dùng đúng máy và trình duyệt đó; mất máy thì Quản trị viên bấm "Cấp lại khóa" |
| Trang nhiệm vụ báo tài khoản chưa có khóa ký      | Tài khoản tạo khóa trước GĐ6 của nhánh A. Quản trị viên bấm "Cấp lại khóa" ở trang tài khoản (GĐ10)                            |
| Tab "Kiểm tra toàn vẹn" báo khóa server đã đổi    | File `server/keys/server-signing-key.pem` bị xóa hoặc thay. Khôi phục file cũ nếu còn; nếu không, báo cả nhóm                  |
| PowerShell không cho chạy script                  | Dùng `setup.cmd`, hoặc `powershell -ExecutionPolicy Bypass -File .\setup.ps1`                                                  |
| `npm install` lỗi khi build `argon2` trên Windows | Cài "Desktop development with C++" của Visual Studio Build Tools, rồi chạy lại                                                 |

## 10. Tài liệu

- `docs/00 Huong dan va phan cong.docx`: danh sách gói, thứ tự làm, bảng phân công.
- `docs/01 Tai lieu phan tich thiet ke.docx`: đặc tả đầy đủ (15 mục).
- `docs/02 Ban mau giao dien/index.html`: bản mẫu giao diện.
- `docs/03 Goi viec/`: 11 tài liệu giao việc M01 đến M11. M03 (smart contract) và M04 (tích hợp blockchain) không còn dùng ở bản tập trung.
- `docs/04 Co so du lieu MySQL/`: bản sao bộ SQL trong `database/`.
- `docs/05 Thiet ke ban tap trung.md`: vì sao bỏ blockchain, cái gì thay cái gì, các điểm khác tài liệu `.docx`.
- `docs/06 Kien truc microservice.md`: các service, cách gọi nhau, mỗi service một database, chạy trong docker, hỏi đáp vấn đáp.
- `docs/07 Deploy VPS.md`: đưa lên VPS (Azure), Caddy lo HTTPS, xóa tài khoản demo, cập nhật, backup, sự cố hay gặp.
- `docs/08 So do kien truc.md`: sơ đồ C4 (ngữ cảnh, container, thành phần, mã dùng chung) và sơ đồ tuần tự cho đăng nhập, mã hóa đầu cuối, chữ ký, chat, kiểm toàn vẹn, bản sao. Đọc trước tiên nếu mới vào dự án.
- `docs/09 Ban sao phi tap trung.md`: bản sao nhật ký trên IPFS riêng, follower của bên khác, khôi phục máy chủ, hỏi đáp vấn đáp về "phi tập trung".
- `deploy/replica-follower/README.md`: cài và chạy follower, xử lý cảnh báo.
- https://localhost:5173/prototype.html: bản mẫu giao diện, chuẩn cho gói M07.

### Điểm khác với tài liệu gói M01

Repo là chuẩn cho các điểm sau; tài liệu `.docx` viết trước khi chốt công nghệ:

- Database là **MySQL 8** (`database/*.sql`, thư viện `mysql2`), không phải MongoDB. `MONGO_URI` thay bằng nhóm biến `MYSQL_*`; TTL của `access_logs` thay bằng event trong `database/03_events.sql`. Gói M02 làm bảng `users`, `refresh_tokens`, `access_logs` theo `01_schema.sql`, không dùng mongoose.
- Gói M02 có vài điểm lệch nhỏ so với tài liệu (sự kiện dùng lại refresh token, miễn CSRF cho login, mã 2FA khi đổi mật khẩu lần đầu). Xem mục "Khác với tài liệu" trong `server/src/identity/README.md`.
- Node.js **24 LTS** (`.nvmrc`, `engines`), không phải 20. Mọi API dùng trong `shared/` (Web Crypto) có sẵn trên cả hai.
- `/api/v1/health` trả `{ ok, db, demoMode, time }`; `ok` là true khi kết nối được MySQL.
- npm 11 chặn install script của thư viện theo mặc định. Hai thư viện cần build (`argon2`, `esbuild`) đã được duyệt trong trường `allowScripts` của `package.json`. Thêm thư viện có install script thì chạy `npm install-scripts ls`, xem xét rồi `npm install-scripts approve <tên>`.
