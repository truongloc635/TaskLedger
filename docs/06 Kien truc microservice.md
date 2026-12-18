# Kiến trúc microservice (nhánh `feature/microservice`)

Tài liệu này tổng kết 4 giai đoạn tách TaskLedger từ một khối (monolith) thành các service: chia thế nào,
các phần nói chuyện với nhau ra sao, chạy thế nào, và vì sao chọn như vậy. Cuối tài liệu có phần hỏi đáp
để chuẩn bị vấn đáp.

| Giai đoạn | Việc                                                                                           | Commit             |
| --------- | ---------------------------------------------------------------------------------------------- | ------------------ |
| GĐ1       | Modular monolith: chia `server/src` thành `identity`, `task` theo lớp; luật ESLint giữ ranh giới | 6456f0a … 675240a  |
| GĐ3       | Thêm phần `ledger`: neo đầu chuỗi nhật ký lên contract `AnchorRegistry` trên chain Anvil        | 044e400            |
| GĐ2a-b    | API nội bộ `/internal`, adapter HTTP, gateway HTTPS, mỗi phần một tiến trình                    | 592607b            |
| GĐ2c      | Mỗi service một database (schema và tài khoản MySQL riêng)                                     | 5e2142c            |
| GĐ4       | Chạy cả hệ trong docker compose, tài liệu này                                                  | 8b16bed            |

(GĐ3 làm trước GĐ2 vì ledger là phần mới: làm trong khối trước cho dễ test, rồi mới tách cùng lúc với hai phần kia.)

## 1. Bức tranh tổng thể

```
                         Trình duyệt (React, khóa bí mật nằm ở đây)
                                       │  HTTPS + WSS, một cổng duy nhất 8443
                                       ▼
 ┌──────────────────────────────────── gateway ─────────────────────────────────────┐
 │ helmet/CSP/HSTS · chặn CSRF · no-store · bảng định tuyến · chuyển tiếp REST + WS  │
 │ phục vụ giao diện đã build (client/dist) · /api/v1/health gộp tình trạng          │
 └──────┬──────────────────────────────┬──────────────────────────────┬─────────────┘
        │ /api/v1/auth, users, admin…  │ /api/v1/tasks, archive, /ws… │ /api/v1/admin/ledger
        ▼                              ▼                              ▼
 ┌──────────────┐  /internal (HTTP) ┌──────────────┐  /internal  ┌──────────────┐
 │  identity    │◄─────────────────►│    task      │◄────────────│   ledger     │
 │ tài khoản,   │  authenticate,    │ nhiệm vụ,    │  chain-head,│ neo mốc lên  │
 │ phiên, 2FA,  │  directory, ...   │ nhật ký hash,│  verify-log │ chain        │
 │ quản trị     │                   │ đính kèm,chat│             │ (không có DB)│
 └──────┬───────┘                   └──────┬───────┘             └──────┬───────┘
        ▼                                  ▼                            ▼
  taskledger_identity               taskledger_task                  Anvil
  (user identity_app)               (user task_app)            contract AnchorRegistry
        └────────── cùng một MySQL 8, khác schema, khác tài khoản ─┘
```

| Service  | Việc                                                                                       | Dữ liệu                                                   | Cổng nội bộ |
| -------- | ------------------------------------------------------------------------------------------ | --------------------------------------------------------- | ----------- |
| gateway  | Cửa duy nhất trình duyệt thấy. Không biết nghiệp vụ, không đọc DB, không đọc body           | không                                                     | 8443 (HTTPS) |
| identity | Đăng nhập 2 bước, phiên, khóa sai, khóa công khai, quản trị tài khoản, nhật ký truy cập     | `taskledger_identity`: users, refresh_tokens, access_logs, ip_bans, security_events, retired_user_keys | 8601 |
| task     | Nhiệm vụ, máy trạng thái, nhật ký hash + chữ ký, biên nhận, đính kèm, kho lưu trữ, chat WS | `taskledger_task`: tasks, task_members, task_feedbacks, submissions, attachments, messages, ws_tickets, task_events, task_event_chain_head | 8602 |
| ledger   | Neo đầu chuỗi nhật ký lên chain định kỳ và bằng nút, kiểm nhật ký với chain                | không có bảng; ví server ở `server/keys/`                 | 8603        |

Chat WebSocket ở lại `task` vì xóa nhiệm vụ phải xóa tin nhắn trong CÙNG một transaction
(`purgeChat`): tách chat ra service khác thì không còn transaction chung.

## 2. Bên trong một service: 4 lớp (GĐ1)

Mỗi phần (`server/src/identity`, `task`, `ledger`) chia giống nhau, học theo cách chia
appcore/infra/present của dự án mẫu:

| Lớp                     | Chứa gì                                                               | Được import gì                       |
| ----------------------- | --------------------------------------------------------------------- | ------------------------------------ |
| `domain/`               | Luật nghiệp vụ thuần: hàm nhận dữ liệu, trả kết quả, không I/O         | chỉ `shared/` và `domain/` khác cùng phần |
| `application/` + `port/` | Ca sử dụng (`makeTaskService(deps)`), mô tả port cần gì              | `domain/`, không biết MySQL hay HTTP |
| `infra/`                | Cài đặt port: `mysql/`, `http/` (gọi service khác), `inprocess/`, `chain/` | thư viện ngoài (mysql2, ethers…)     |
| `present/`              | Router HTTP, WebSocket, job định kỳ                                   | `application/` qua `wiring.js`       |

`wiring.js` lắp ráp: tạo repository, adapter, truyền vào `makeXxxService`. `index.js` là cửa duy nhất
phần khác được nhìn vào. Luật `no-restricted-imports` trong `eslint.config.js` bắt lỗi ngay khi lỡ import
sai chiều (domain gọi infra, task đọc thẳng file trong identity, gateway import code service…).

## 3. Các phần nói chuyện với nhau thế nào (GĐ2)

Mỗi chỗ phần này cần phần kia là một **port**. Mỗi port có hai cách cài, chọn theo `TASKLEDGER_MODE`:

| Chế độ               | Cài đặt port                                                   | Chạy bằng                                  |
| -------------------- | -------------------------------------------------------------- | ------------------------------------------ |
| `monolith` (mặc định) | `infra/inprocess/*`: gọi hàm của `index.js` phần kia           | `npm run dev` (một tiến trình)             |
| `services`           | `infra/http/*`: gọi API `/internal/...` của service kia qua HTTP | `npm run dev:services` hoặc `npm run services:up` |

Code nghiệp vụ không đổi một dòng giữa hai chế độ: đó là lợi ích của port/adapter. File chọn adapter
(vd `task/infra/identity.js`) dùng `await import()` để chế độ `services` không nạp code của phần kia.

**API nội bộ** (`platform/internalHttp.js`):

- Đường dẫn `/internal/...`, chỉ nhận lời gọi có header `X-Internal-Token` đúng `INTERNAL_SERVICE_TOKEN`
  (so bằng `timingSafeEqual`). Gateway không có `/internal` trong bảng định tuyến nên trình duyệt không bao
  giờ gọi tới được.
- Trả `{ result }`. Lỗi của service kia (404, 409…) được chuyển nguyên mã và thông báo; service kia không
  trả lời thì thành 503 `SERVICE_UNAVAILABLE`.

| Ai gọi ai        | Endpoint nội bộ                                                                    | Để làm gì                                               |
| ---------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------- |
| task, ledger → identity | `POST /internal/authenticate`                                               | Cookie phiên này là ai, vai trò gì (`platform/remoteAuth.js`) |
| task → identity  | `GET /internal/directory/{candidate,profile,keys}/:userId`, `POST .../display-names`, `.../signing-keys` | Thông tin người nhận việc, khóa công khai, khóa ký cũ |
| task → identity  | `POST /internal/access-log`                                                        | Ghi nhật ký truy cập                                     |
| identity → task  | `GET /internal/identity/open-tasks-above`, `POST .../disconnect-user`              | Hạ cấp mật / khóa tài khoản: kiểm nhiệm vụ đang mở, ngắt WS |
| ledger → task    | `GET /internal/ledger/chain-head`, `.../entry-hash/:eventId`, `POST .../verify-log` | Đầu chuỗi để neo, hash một dòng, kiểm cả chuỗi          |

**Xác thực**: chỉ identity kiểm phiên (giải JWT, tra bảng `refresh_tokens`). Task và ledger không tự giải
JWT mà chuyển nguyên header Cookie sang `POST /internal/authenticate`. Khóa tài khoản hay đăng xuất có
hiệu lực ngay ở mọi service, không có bản sao phiên nằm lại ở đâu.

**IP thật của trình duyệt**: service đứng sau gateway nên IP của kết nối là IP gateway. Gateway ghi đè
`X-Forwarded-For`; service chỉ tin header đó khi request đến từ gateway (`platform/trustedProxy.js`:
`loopback` khi cùng máy, `private` trong docker). Giới hạn đăng nhập theo IP, nhật ký truy cập, vé
WebSocket (vé phải dùng từ đúng IP đã xin) vẫn đúng.

## 4. Mỗi service một database (GĐ2c)

- Một máy chủ MySQL, hai schema `taskledger_identity`, `taskledger_task`, hai tài khoản `identity_app`,
  `task_app`. Mỗi tài khoản chỉ có quyền trên schema của mình (test `pool.test.js` chứng minh task_app
  đọc `taskledger_identity.users` bị `ER_TABLEACCESS_DENIED_ERROR`).
- Khóa ngoại chéo schema (`tasks.leader_id → users.id`…) bị bỏ: database không còn đảm bảo người đó tồn
  tại, nên task hỏi identity (`directory/candidate`) trước khi giao việc. Tài khoản không bao giờ bị xóa
  cứng (chỉ khóa, hủy), nên id cũ vẫn tra được.
- Bảng nhật ký vẫn giữ luật cũ: `task_app` chỉ INSERT, SELECT trên `task_events`; trigger chặn UPDATE,
  DELETE kể cả root.
- Chuyển dữ liệu cũ: `database/08_split_schemas.sql` dùng `RENAME TABLE` (chuyển bảng sang schema mới
  không chép dữ liệu), tạo lại trigger, event, tài khoản.
- Vì sao không tách hẳn hai máy chủ MySQL: máy demo chỉ có một máy. Tách schema + tài khoản đã đủ để
  service này không đọc được dữ liệu của service kia; muốn tách máy chỉ cần đổi `MYSQL_HOST` của một service.

## 5. Ledger: chain chỉ làm nhân chứng (GĐ3)

Chi tiết ở `docs/05 Thiet ke ban tap trung.md` mục 9 và `server/src/ledger/README.md`. Tóm tắt: mỗi 10
phút (hoặc khi Quản trị viên bấm "Neo ngay"), ledger lấy `(lastEventId, eventCount, entryHash)` của dòng
nhật ký cuối từ task, ghi lên contract `AnchorRegistry` bằng ví của server. Contract chỉ cho thêm, mốc sau
phải lớn hơn mốc trước. "Kiểm với chain" so từng mốc trên chain với nhật ký hiện tại: ai có root sửa một
dòng cũ rồi tính lại cả chuỗi cho liền thì vẫn lệch với mốc đã nằm trên chain. Chain tắt thì trả 503
`LEDGER_UNAVAILABLE`, phần còn lại của hệ thống vẫn chạy.

## 6. Chạy

Có ba cách chạy, cùng một mã nguồn:

| Cách                     | Lệnh                                       | Giao diện               | Khi nào dùng                         |
| ------------------------ | ------------------------------------------ | ----------------------- | ------------------------------------ |
| Một khối                 | `npm run db:up` rồi `npm run dev`          | https://localhost:5173  | Code hằng ngày, debug dễ nhất        |
| Tách tiến trình trên máy | `npm run db:up` rồi `npm run dev:services` | https://localhost:5173  | Xem log từng service, debug gọi nội bộ |
| Cả hệ trong docker (GĐ4) | `npm run services:up`                      | https://localhost:8443  | Demo, gần với cách triển khai thật   |

### Chạy trong docker (GĐ4)

```bash
npm run env:init        # một lần: tạo .env (mật khẩu, khóa sinh ngẫu nhiên)
npm run certs           # một lần: chứng chỉ HTTPS cho localhost (mkcert)
npm run services:up     # build image, bật MySQL, Anvil, 3 service, gateway; chờ tất cả khỏe
npm run services:logs   # xem log
npm run services:down   # tắt (dữ liệu vẫn còn trong volume)
```

Trước khi chạy phải tắt `npm run dev` (trùng cổng 8443). Lần đầu build mất vài phút.

Những gì `docker-compose.yml` làm (profile `services`):

- **Một image cho cả 4 tiến trình** (`Dockerfile`): build nhiều bước. Bước build giao diện (`vite build`)
  và bước cài thư viện server (bỏ devDependencies) tách riêng; image cuối chạy bằng user `node`, không
  chứa `.env`, `certs/`, `server/keys/` (`.dockerignore`).
- **`db-init`**: chạy một lần, đặt mật khẩu thật cho `identity_app`, `task_app` (giống `npm run
  db:password`), xong thì thoát. Các service chờ nó xong mới bật.
- **Thứ tự bật theo healthcheck** (`server/scripts/healthcheck.js`): identity khỏe → task → ledger (chờ
  thêm Anvil) → gateway. `--wait` chờ tới khi gateway báo khỏe.
- **Đặc quyền tối thiểu với bí mật**: không dùng `env_file: .env` (như thế container nào cũng nhận đủ mọi
  mật khẩu). Biến chung ghi ở khối `x-service-env`; `MYSQL_IDENTITY_PASSWORD` chỉ identity có,
  `MYSQL_TASK_PASSWORD` chỉ task có, không container nào có `MYSQL_ROOT_PASSWORD` trừ `mysql` và `db-init`.
- **Chỉ gateway publish cổng** (`127.0.0.1:8443`). identity, task, ledger chỉ gọi được từ trong mạng
  của compose. MySQL (3307 ở nhánh này) và Anvil (8545) vẫn mở cho máy local như trước, để dùng `db:shell`
  và test.
- **Volume**: `task-uploads` (file đính kèm), `task-keys` (khóa ký biên nhận), `ledger-keys` (ví server,
  địa chỉ contract). Tạo lại container không mất khóa; `docker compose down -v` mới xóa.
- **Gateway phục vụ giao diện**: image có `CLIENT_DIST_DIR=client/dist`, gateway trả file tĩnh và trả
  `index.html` cho mọi đường dẫn không phải `/api` (React dùng BrowserRouter). Một cổng HTTPS cho giao
  diện, API và WebSocket nên CSP `'self'` đủ dùng.

### Biến môi trường mới của nhánh

| Biến                                          | Ai dùng            | Ý nghĩa                                                                   |
| --------------------------------------------- | ------------------ | ------------------------------------------------------------------------- |
| `TASKLEDGER_MODE`                             | mọi tiến trình     | `monolith` / `services` (các file `main.js` tự đặt `services`)           |
| `INTERNAL_SERVICE_TOKEN`                      | mọi service        | Khóa của API `/internal`. Bắt buộc ở chế độ `services`                    |
| `IDENTITY_/TASK_/LEDGER_SERVICE_PORT`, `..._URL` | gateway, service | Cổng nội bộ, địa chỉ gọi nhau (docker: `http://identity:8601`…)          |
| `SERVICE_HOST`                                | service            | Nghe trên đâu: `127.0.0.1` trên máy, `0.0.0.0` trong container            |
| `TRUSTED_PROXY`                               | service            | Tin `X-Forwarded-For` từ `loopback` hay `private` (docker)               |
| `MYSQL_IDENTITY_PASSWORD`, `MYSQL_TASK_PASSWORD` (+ `_DATABASE`, `_USER`) | identity, task | Tài khoản MySQL của từng service |
| `MYSQL_ALLOW_PUBLIC_KEY_RETRIEVAL`            | identity, task     | `true` chỉ trong mạng docker (MySQL ở container khác, không TLS)         |
| `MYSQL_CONTAINER`, `MYSQL_PORT`               | compose, `db:*`    | Tên container, cổng MySQL (nhánh này: `taskledger-ms-mysql`, 3307)       |
| `CLIENT_DIST_DIR`                             | gateway            | Có thì gateway phục vụ giao diện đã build                                 |
| `LEDGER_RPC_URL`, `LEDGER_ANCHOR_INTERVAL_MINUTES` | ledger        | Địa chỉ Anvil, chu kỳ neo (0 = chỉ neo bằng nút)                         |

## 7. Kiểm thử

- `npm test`: server 307 test (thêm `services.test.js` chạy thật 3 service + gateway trên cổng 186xx,
  `trustedProxy.test.js`, test phân quyền schema trong `pool.test.js`, `ledger.test.js` với Anvil thật),
  client 148, shared 63.
- Docker (kiểm tay khi làm GĐ4): 6 container khỏe; health gộp `ok`; giao diện, đường dẫn SPA, file
  assets cache lâu; `/api/v1/tasks` không cookie 401; đăng nhập qua gateway, nhật ký truy cập ghi IP của
  trình duyệt (không phải IP gateway); WebSocket mở qua gateway (vé khớp IP); Quản trị viên neo mốc lên
  Anvil và "Kiểm với chain" khớp; container gateway, ledger không có mật khẩu MySQL nào.

## 8. Giới hạn đã biết

- **Một điểm hỏng**: identity tắt thì task, ledger không xác thực được ai (503). Đây là đánh đổi của việc
  để identity giữ phiên duy nhất; muốn khắc phục phải cho service tự kiểm JWT (thêm cache, khó thu hồi phiên).
- **Không có transaction xuyên service**: vd khóa tài khoản (identity) rồi ngắt WS (task) là hai bước; bước
  sau lỗi thì bước trước không quay lại. Chấp nhận được vì bước sau chỉ là dọn dẹp, phiên đã bị thu hồi.
- **Gọi đồng bộ HTTP**, không có hàng đợi tin nhắn (Kafka, RabbitMQ): đủ cho quy mô đồ án, ít thành phần
  phải vận hành.
- **Mọi service vẫn đọc `JWT_SECRET`, `TOTP_ENC_KEY`** vì `platform/config.js` kiểm chung; chỉ mật khẩu
  MySQL là đã tách theo service.
- **IP trong docker trên Windows/Mac**: Docker Desktop chuyển cổng qua máy ảo nên mọi trình duyệt trên máy
  hiện cùng một IP (vd `172.21.0.1`). Chạy trên Linux thì là IP thật.
- Giao diện chạy trong docker là bản build: sửa code client phải `npm run services:up` lại (build lại image).

## 9. Hỏi đáp khi vấn đáp

**Microservice khác modular monolith ở đâu?** Monolith chia module nhưng chạy chung tiến trình, chung DB,
gọi nhau bằng hàm. Microservice: mỗi phần một tiến trình, một DB, gọi nhau qua mạng. Nhánh này giữ được
cả hai vì nghiệp vụ chỉ biết port; đổi adapter là đổi chế độ.

**Vì sao làm modular monolith trước rồi mới tách?** Tách ngay thì vừa phải sửa ranh giới vừa phải xử lý
mạng, lỗi lẫn vào nhau. Làm GĐ1 trước, test xanh, ESLint giữ ranh giới; đến GĐ2 chỉ thêm adapter HTTP,
nghiệp vụ không đổi nên dễ chứng minh không hỏng gì.

**Service tin nhau thế nào? Lỡ ai gọi thẳng vào task-service?** Service không publish cổng ra ngoài
(docker) hoặc chỉ nghe 127.0.0.1 (trên máy). API `/internal` thêm khóa `X-Internal-Token`. API công khai
của service vẫn kiểm phiên qua identity và CSRF, như khi đi qua gateway.

**Gateway có phải điểm yếu không?** Gateway không có bí mật nào ngoài chứng chỉ HTTPS, không đọc DB. Chiếm
được gateway thì đọc được lưu lượng (như chiếm server cũ), nhưng nội dung nhiệm vụ vẫn mã hóa đầu cuối
trong trình duyệt và mọi hành động vẫn phải có chữ ký của người làm.

**Mất khóa ngoại thì sao giữ dữ liệu đúng?** Kiểm ở tầng ứng dụng (task hỏi identity trước khi ghi), và
tài khoản không bao giờ bị xóa cứng nên không có id "mồ côi".

**Vì sao ledger không có DB?** Mọi thứ nó cần đã ở chỗ khác: nhật ký ở task, mốc neo ở trên chain. Thêm DB
là thêm một bản sao có thể lệch.

**Docker healthcheck để làm gì?** `depends_on` chỉ chờ container **bật**, không chờ service **sẵn sàng**.
Healthcheck hỏi `/internal/health` (có kiểm DB) nên task chỉ bật khi identity thật sự trả lời được.

## 10. Gộp về `main`

Nhánh này đổi cấu trúc `server/src` (thư mục `routes/`, `auth/` cũ chuyển vào `identity/`, `task/`), nên
gộp sẽ đụng các file đang sửa dở trên `main`. Thứ tự an toàn:

1. Trên `main`: commit (hoặc `git stash`) các file đang sửa.
2. Mở Pull Request `feature/microservice` → `main`, xem từng chỗ xung đột: thay đổi trên `main` ở
   `server/src/routes/*.js`, `auth/*.js` phải chuyển sang file tương ứng trong `identity/` hoặc `task/`
   (xem README của từng phần).
3. Máy đã có dữ liệu cũ: backup (`mysqldump`), chạy `database/08_split_schemas.sql` bằng root, thêm
   `MYSQL_IDENTITY_PASSWORD`, `MYSQL_TASK_PASSWORD` (`npm run env:init`), rồi `npm run db:password`.
4. `npm test`, `npm run lint`, chạy thử cả ba cách ở mục 6.
