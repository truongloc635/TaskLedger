# TaskLedger

Hệ thống Quản lý Nhiệm vụ Bí mật Phi tập trung: Node.js, React, MySQL 8, blockchain (Hardhat), chat WebSocket mã hóa đầu-cuối. Đồ án môn học, kèm đề bài 20 (phát hiện và phòng chống tấn công WebSocket).

Repo này là **bộ khung khởi tạo**: gói M01 (nền tảng) đã làm sẵn, các gói M02 đến M11 làm tiếp theo tài liệu trong `docs/`. Sau khi cài xong, trang https://localhost:5173/kiem-tra hiện 6 dòng kiểm tra (server, MySQL, blockchain, contract, mã hóa trình duyệt, MetaMask); đủ 6 dòng OK là môi trường đã sẵn sàng.

## 1. Cài công cụ (mỗi máy một lần)

| Công cụ  | Phiên bản                                 | Windows                                                                                                  | macOS                                           | Linux (Ubuntu)                                                                                       |
| -------- | ----------------------------------------- | -------------------------------------------------------------------------------------------------------- | ----------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Node.js  | 24 LTS                                    | `winget install CoreyButler.NVMforWindows`, mở PowerShell mới: `nvm install 24` rồi `nvm use 24`         | `brew install nvm`, rồi `nvm install 24`        | Cài nvm (github.com/nvm-sh/nvm), rồi `nvm install 24`                                                |
| Git      | bất kỳ                                    | `winget install Git.Git`                                                                                 | `xcode-select --install`                        | `sudo apt install git`                                                                               |
| Docker   | Docker Desktop hoặc Engine, có Compose v2 | Chạy `wsl --install` (khởi động lại máy), rồi `winget install Docker.DockerDesktop` và mở Docker Desktop | `brew install --cask docker`, mở Docker Desktop | Theo docs.docker.com/engine/install, rồi `sudo usermod -aG docker $USER` và đăng xuất, đăng nhập lại |
| mkcert   | bất kỳ                                    | `winget install FiloSottile.mkcert` (hoặc `choco install mkcert`)                                        | `brew install mkcert nss`                       | `sudo apt install libnss3-tools mkcert`                                                              |
| MetaMask | tiện ích trình duyệt                      | Chrome hoặc Edge: metamask.io                                                                            | như Windows                                     | như Windows                                                                                          |
| VS Code  | khuyến nghị                               | `winget install Microsoft.VisualStudioCode`                                                              | `brew install --cask visual-studio-code`        | code.visualstudio.com                                                                                |

Mở VS Code ở thư mục dự án, chọn "Install" khi được gợi ý cài các tiện ích khuyến nghị (ESLint, Prettier, Solidity, Docker, MySQL).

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

Script làm lần lượt 7 bước, chạy lại nhiều lần không sao:

1. Kiểm tra công cụ và các cổng 3306, 8545, 8443, 5173.
2. Tạo `.env` với mật khẩu MySQL, JWT_SECRET, TOTP_ENC_KEY sinh ngẫu nhiên riêng cho máy này.
3. `npm install` cho cả 5 workspace.
4. Tạo chứng chỉ HTTPS cho localhost bằng mkcert (cần cho cookie Secure và WSS).
5. Khởi động MySQL 8 bằng Docker; lần đầu MySQL tự chạy 4 file trong `database/`.
6. Đặt mật khẩu thật (trong `.env`) cho tài khoản MySQL `taskledger_app`.
7. Biên dịch smart contract.

### Không dùng Docker (tự cài MySQL 8.0.16 trở lên)

Chạy `bash setup.sh --no-docker` hoặc `.\setup.ps1 -NoDocker`, rồi tự chạy SQL bằng tài khoản root:

```bash
mysql -u root -p < database/01_schema.sql
mysql -u root -p < database/02_app_user.sql
mysql -u root -p < database/03_events.sql
mysql -u root -p < database/04_seed_demo.sql     # chỉ máy demo; máy khác dùng npm run seed:admin
mysql -u root -p -e "ALTER USER 'taskledger_app'@'%' IDENTIFIED BY '<MYSQL_PASSWORD trong .env>'"
```

Bật `event_scheduler=ON` trong `my.cnf` (Windows: `my.ini`). XAMPP dùng MariaDB nên không chạy được bộ SQL này.

## 4. Chạy hằng ngày

```bash
npm run db:up     # nếu MySQL chưa chạy (Docker Desktop phải đang mở)
npm run dev       # Hardhat, deploy contract, server, client trong cùng một cửa sổ
```

Kiểm tra nhanh bằng dòng lệnh: `curl -k https://localhost:8443/api/v1/health` phải trả `"ok":true,"db":true,"chain":true`.

Mở https://localhost:5173. Mỗi lần `npm run dev`, Hardhat tạo chain mới: contract được deploy lại và 5 ví mẫu được đăng ký lại tự động.

### Cấu hình MetaMask (một lần)

1. MetaMask, chọn mạng, "Thêm mạng thủ công": tên `Hardhat Local`, RPC `http://127.0.0.1:8545`, chain ID `31337`, ký hiệu `ETH`.
2. "Thêm tài khoản", "Nhập tài khoản", dán khóa bí mật dưới đây cho tài khoản cần dùng khi thử.

| Số  | Người dùng mẫu                        | Địa chỉ                                    | Khóa bí mật                                                          |
| --- | ------------------------------------- | ------------------------------------------ | -------------------------------------------------------------------- |
| 0   | registrar (server dùng, không import) | 0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266 | `0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80` |
| 1   | duc.tm · Lãnh đạo · Tuyệt mật         | 0x70997970c51812dc3a010c7d01b50e0d17dc79c8 | `0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d` |
| 2   | ha.lt · Lãnh đạo · Tối mật            | 0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc | `0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a` |
| 3   | an.nv · Nhân viên · Tuyệt mật         | 0x90f79bf6eb2c4f870365e785982e1f101e93b906 | `0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6` |
| 4   | chi.pq · Nhân viên · Tối mật          | 0x15d34aaf54267db7d7c367839aaf71a00a2c6a65 | `0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a` |
| 5   | long.dh · Nhân viên · Mật             | 0x9965507d1a55bcc2695c58ba16fb37d819b0a4dc | `0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba` |

Đây là các khóa thử nghiệm mặc định của Hardhat, ai cũng biết. **Chỉ dùng trên mạng local, không bao giờ nạp tiền thật vào các địa chỉ này.** Tài khoản đăng nhập web của dữ liệu mẫu đều có mật khẩu `Matkhau@123`.

Sau mỗi lần chain khởi động lại, MetaMask có thể báo lỗi nonce: vào Cài đặt, Nâng cao, "Xóa dữ liệu hoạt động".

## 5. Lệnh thường dùng

| Lệnh                              | Việc                                                                                               |
| --------------------------------- | -------------------------------------------------------------------------------------------------- |
| `npm run dev`                     | Chạy toàn bộ hệ thống                                                                              |
| `npm run doctor`                  | Kiểm tra công cụ và cổng                                                                           |
| `npm run db:up` / `db:down`       | Bật, tắt MySQL                                                                                     |
| `npm run db:reset`                | Xóa sạch database và tạo lại từ 4 file SQL (mất hết dữ liệu)                                       |
| `npm run db:shell`                | Vào dòng lệnh MySQL bằng tài khoản ứng dụng (thêm `-- --root` để vào bằng root)                    |
| `npm run db:password`             | Đặt lại mật khẩu `taskledger_app` theo `.env`                                                      |
| `npm run seed:admin`              | Tạo tài khoản `admin` từ `SEED_ADMIN_PASSWORD` khi không nạp dữ liệu mẫu; chạy lại không tạo trùng |
| `npm run certs`                   | Tạo lại chứng chỉ HTTPS                                                                            |
| `npm test`                        | Chạy test mọi workspace                                                                            |
| `npm run lint` / `npm run format` | Kiểm tra, định dạng mã                                                                             |
| `npm run attack -- A4`            | Chạy kịch bản tấn công (gói M10)                                                                   |

## 6. Cấu trúc thư mục

| Thư mục      | Nội dung                                                                                                                                                                                                                                                                                                                                                                    | Gói phụ trách                          |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| `database/`  | 4 file SQL, README cách chạy                                                                                                                                                                                                                                                                                                                                                | M01 (đã xong)                          |
| `shared/`    | canonicalJson, sha256Hex, hằng số dùng chung, hash nhiệm vụ và chatDigest, schema tin WebSocket `wsSchemas.js`, `contract.json` (tự sinh)                                                                                                                                                                                                                                   | M01 (đã xong), M08 thêm `wsSchemas.js` |
| `server/`    | Express + ws, HTTPS cổng 8443. Đã có: cấu hình, pool MySQL, kết nối chain, `/api/v1/health`, xác thực và quản trị tài khoản (M02, xem `server/src/auth/README.md`), API nhiệm vụ (M05, xem `server/src/tasks/README.md`), liên kết ví, xác minh giao dịch, listener, reconcile (M04, xem `server/src/chain/README.md`), WebSocket chat (M08, xem `server/src/ws/README.md`) | M04, M05, M08, M09                     |
| `client/`    | React + Vite cổng 5173. Đủ 16 màn hình SC01–SC16 (M07, xem `client/README.md`), thư viện mã hóa đầu-cuối (M06, xem `client/src/crypto/README.md`), trang kiểm tra cài đặt `/kiem-tra`                                                                                                                                                                                       | M06, M07                               |
| `contracts/` | Hardhat. Đã có: contract `TaskLedger.sol` đủ T1 đến T7 (M03, xem `contracts/README.md`), deploy, đăng ký ví mẫu, 44 test độ phủ 100%                                                                                                                                                                                                                                        | M03                                    |
| `attacks/`   | Khung chạy kịch bản, chặn đích ngoài localhost, ghi CSV                                                                                                                                                                                                                                                                                                                     | M10                                    |
| `scripts/`   | Script cài đặt và tiện ích                                                                                                                                                                                                                                                                                                                                                  | M01 (đã xong)                          |
| `docs/`      | Tài liệu thiết kế, hướng dẫn phân công, 11 tài liệu gói việc                                                                                                                                                                                                                                                                                                                |                                        |

Mỗi thư mục con có `README.md` ghi gói nào làm phần đó.

## 7. Quy tắc làm việc

- Làm trên nhánh `feature/<mã gói>-<mô tả>`, commit bắt đầu bằng mã gói (`M05: thêm POST /tasks`), mở Pull Request vào `main`, có một người duyệt.
- **SQL luôn tham số hóa** (`?`). ESLint báo lỗi khi ghép SQL bằng template string; ngoại lệ duy nhất là `server/src/ws/vulnerable/`.
- **Không commit bí mật**: `.env`, `certs/`, khóa riêng. `.gitignore` đã chặn sẵn.
- Không đổi thứ tự enum trong `TaskLedger.sol` và `shared/src/constants.js`.
- Đổi cấu trúc database: thêm file `database/05_...sql`, báo cả nhóm, mọi người chạy `npm run db:reset`.
- Đổi giao diện giữa các gói (API, ABI, schema tin nhắn): báo cả nhóm trước khi merge.

## 8. Lỗi thường gặp

| Hiện tượng                                                 | Cách xử lý                                                                                                                                              |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Cổng 3306 đang bị dùng`                                   | Tắt XAMPP hoặc MySQL cài sẵn, hoặc đổi cổng ở `docker-compose.yml` và `MYSQL_PORT`                                                                      |
| `Docker: đã cài nhưng chưa chạy`                           | Mở Docker Desktop, chờ biểu tượng chuyển xanh                                                                                                           |
| Trang kiểm tra: MySQL LỖI                                  | `npm run db:up`, rồi `npm run db:password`                                                                                                              |
| `Access denied for user 'taskledger_app'`                  | `npm run db:password`                                                                                                                                   |
| Trình duyệt báo kết nối không an toàn                      | `npm run certs -- --force`, đóng hết cửa sổ trình duyệt rồi mở lại                                                                                      |
| MetaMask báo nonce too high                                | Cài đặt, Nâng cao, Xóa dữ liệu hoạt động                                                                                                                |
| Dữ liệu trong MySQL không khớp chain sau khi khởi động lại | Chain mới mỗi lần `npm run dev`; xóa dữ liệu thử bằng `npm run db:reset`. Server in `reconcile: ... có thể node đã khởi động lại` là dấu hiệu cần reset |
| PowerShell không cho chạy script                           | Dùng `setup.cmd`, hoặc `powershell -ExecutionPolicy Bypass -File .\setup.ps1`                                                                           |
| `npm install` lỗi khi build `argon2` trên Windows          | Cài "Desktop development with C++" của Visual Studio Build Tools, rồi chạy lại                                                                          |

## 9. Tài liệu

- `docs/00 Huong dan va phan cong.docx`: danh sách gói, thứ tự làm, bảng phân công.
- `docs/01 Tai lieu phan tich thiet ke.docx`: đặc tả đầy đủ (15 mục).
- `docs/02 Ban mau giao dien/index.html`: bản mẫu giao diện.
- `docs/03 Goi viec/`: 11 tài liệu giao việc M01 đến M11.
- https://localhost:5173/prototype.html: bản mẫu giao diện, chuẩn cho gói M07.

### Điểm khác với tài liệu gói M01

Repo là chuẩn cho các điểm sau; tài liệu `.docx` viết trước khi chốt công nghệ:

- Database là **MySQL 8** (`database/*.sql`, thư viện `mysql2`), không phải MongoDB. `MONGO_URI` thay bằng nhóm biến `MYSQL_*`; TTL của `access_logs` thay bằng event trong `database/03_events.sql`. Gói M02 làm bảng `users`, `refresh_tokens`, `access_logs` theo `01_schema.sql`, không dùng mongoose.
- Gói M02 có vài điểm lệch nhỏ so với tài liệu (sự kiện dùng lại refresh token, miễn CSRF cho login, mã 2FA khi đổi mật khẩu lần đầu). Xem mục "Khác với tài liệu" trong `server/src/auth/README.md`.
- Node.js **24 LTS** (`.nvmrc`, `engines`), không phải 20. Mọi API dùng trong `shared/` (Web Crypto) có sẵn trên cả hai.
- `/api/v1/health` trả `{ ok, db, chain }` dạng boolean; `chain` là true khi node Hardhat chạy và contract đã deploy. Chi tiết (block, địa chỉ) nằm trong `chainInfo`.
- npm 11 chặn install script của thư viện theo mặc định. Bốn thư viện cần build (`argon2`, `esbuild`, `keccak`, `secp256k1`) đã được duyệt trong trường `allowScripts` của `package.json`. Thêm thư viện có install script thì chạy `npm install-scripts ls`, xem xét rồi `npm install-scripts approve <tên>`.
