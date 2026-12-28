# Sơ đồ kiến trúc TaskLedger (C4 và sơ đồ tuần tự)

Tài liệu cho người **bảo trì** và người **mới vào học** hệ thống. Đọc từ trên xuống: mỗi mức C4 phóng to
một ô của mức trước. Những luồng khó hiểu nếu chỉ nhìn khung (đăng nhập, mã hóa đầu cuối, chữ ký, chat,
bản sao) có sơ đồ tuần tự riêng ở mục 5.

Sơ đồ viết bằng [Mermaid](https://mermaid.js.org): GitHub và VS Code (bản xem trước Markdown) tự vẽ. Sơ đồ
là chữ nên sửa cùng commit với code (mục 6).

| Mức | Trả lời câu hỏi | Mục |
| --- | --- | --- |
| 1. Ngữ cảnh | Hệ thống phục vụ ai, nói chuyện với hệ thống nào bên ngoài | 1 |
| 2. Container | Gồm những tiến trình, kho dữ liệu nào; chạy ở đâu; nói chuyện bằng gì | 2 |
| 3. Thành phần | Bên trong một service chia thế nào | 3 |
| 4. Mã | Hàm dùng chung giữa server và trình duyệt | 4 |
| Tuần tự | Một việc cụ thể đi qua các phần theo thứ tự nào | 5 |

Quy ước màu: **xanh đậm** là người, **xanh** là phần của TaskLedger, **xám** là hệ thống bên ngoài hay
của bên khác, **hình trụ** là kho dữ liệu.

## 1. Mức 1: Ngữ cảnh hệ thống

```mermaid
flowchart TB
  leader["<b>Lãnh đạo</b><br/>[Người]<br/>Giao nhiệm vụ, duyệt bài,<br/>hoàn thành hay hủy"]
  staff["<b>Nhân viên</b><br/>[Người]<br/>Nhận việc, phản hồi,<br/>nộp bài, chat"]
  admin["<b>Quản trị viên</b><br/>[Người]<br/>Tài khoản, giám sát an ninh,<br/>kiểm toàn vẹn, bản sao<br/>(KHÔNG xem nội dung nhiệm vụ)"]

  system["<b>TaskLedger</b><br/>[Hệ thống phần mềm]<br/>Quản lý nhiệm vụ mật: nội dung mã hóa đầu cuối<br/>trên trình duyệt, mỗi hành động có chữ ký người làm,<br/>nhật ký nối chuỗi hash không sửa được mà không lộ"]

  totp["<b>Ứng dụng xác thực</b><br/>[Hệ thống ngoài]<br/>Google Authenticator...<br/>sinh mã TOTP 6 số"]
  follower["<b>Node follower</b><br/>[Hệ thống của bên khác]<br/>Kéo gói nhật ký qua IPFS riêng,<br/>kiểm rồi ghim, không bao giờ gỡ"]
  acme["<b>Let's Encrypt</b><br/>[Hệ thống ngoài]<br/>Cấp chứng chỉ HTTPS<br/>cho taskledger.tech"]

  leader -- "Dùng qua trình duyệt, HTTPS" --> system
  staff -- "Dùng qua trình duyệt, HTTPS + WSS" --> system
  admin -- "Dùng qua trình duyệt, HTTPS" --> system
  leader & staff & admin -. "Đọc mã 2FA" .-> totp
  follower -- "Hỏi gói mới nhất (HTTPS, khóa follower),<br/>kéo gói (libp2p, cổng 4001)" --> system
  system -. "Xin chứng chỉ (ACME)" .-> acme

  classDef person fill:#08427b,stroke:#052e56,color:#fff
  classDef internal fill:#1168bd,stroke:#0b4884,color:#fff
  classDef external fill:#999,stroke:#6b6b6b,color:#fff
  class leader,staff,admin person
  class system internal
  class totp,follower,acme external
```

Ba điều cần nhớ ở mức này:

- **Khóa bí mật của người dùng nằm trên thiết bị của họ**, không bao giờ lên server. Server chỉ thấy bản
  mã, nên Quản trị viên (và kẻ chiếm server) không đọc được nhiệm vụ.
- **Mỗi hành động mang chữ ký ECDSA của người làm.** Server không làm giả được hành động của ai.
- **Follower là của bên khác.** Server không ra lệnh được cho nó: đó là phần "phi tập trung".

## 2. Mức 2: Container

Bản deploy trên VPS (`docker-compose.yml`, profile `services` và `deploy`). Chạy ở máy dev bằng
`npm run dev` thì identity, task, ledger, gateway gộp thành **một tiến trình** (chế độ `monolith`), các
khung còn lại giữ nguyên.

```mermaid
flowchart TB
  user["<b>Người dùng</b><br/>[Người]<br/>Lãnh đạo, Nhân viên,<br/>Quản trị viên"]

  subgraph browser["Máy của người dùng"]
    spa["<b>Ứng dụng web</b><br/>[Container: React, Vite, Tailwind]<br/>Giao diện, mã hóa, giải mã, ký<br/>bằng Web Crypto"]
    ls[("<b>localStorage</b><br/>[Kho trên trình duyệt]<br/>Bản bọc khóa bí mật (PBKDF2),<br/>biên nhận, khóa server đã ghi nhớ")]
  end

  subgraph vps["VPS Azure (Ubuntu, docker compose)"]
    caddy["<b>Caddy</b><br/>[Container: Caddy 2]<br/>HTTPS thật (Let's Encrypt),<br/>cổng 80, 443"]
    gateway["<b>gateway</b><br/>[Container: Node, Express]<br/>Cửa duy nhất: CSP, HSTS, CSRF,<br/>định tuyến REST + WS,<br/>phục vụ client/dist. Cổng 8443"]
    identity["<b>identity</b><br/>[Container: Node, Express]<br/>Đăng nhập 2 bước, phiên JWT,<br/>khóa công khai, quản trị tài khoản,<br/>nhật ký truy cập. Cổng 8601"]
    task["<b>task</b><br/>[Container: Node, Express, ws]<br/>Nhiệm vụ, máy trạng thái, chữ ký,<br/>nhật ký hash, biên nhận, file,<br/>chat WebSocket, đóng gói bản sao.<br/>Cổng 8602"]
    ledger["<b>ledger</b><br/>[Container: Node, ethers]<br/>Neo đầu chuỗi nhật ký lên chain,<br/>kiểm nhật ký với chain.<br/>Cổng 8603, không có DB"]
    mysql[("<b>MySQL 8</b><br/>[Container: kho dữ liệu]<br/>schema taskledger_identity<br/>schema taskledger_task<br/>mỗi schema một tài khoản riêng")]
    anvil[("<b>Anvil</b><br/>[Container: chain EVM]<br/>Contract AnchorRegistry<br/>chỉ cho thêm mốc")]
    ipfs[("<b>IPFS node</b><br/>[Container: kubo]<br/>Mạng IPFS riêng (swarm key).<br/>API 5001 nội bộ, swarm 4001")]
    vol[("<b>Volume</b><br/>task-uploads: file bản mã<br/>task-keys: khóa ký server<br/>ledger-keys: ví server")]
  end

  subgraph other["Máy của bên khác"]
    fscript["<b>replica-follow.mjs</b><br/>[Container: Node script]<br/>Kiểm gói, ghim, cảnh báo"]
    fipfs[("<b>IPFS follower</b><br/>[Container: kubo]<br/>Giữ các gói đã ghim")]
  end

  user --> spa
  spa <--> ls
  spa -- "HTTPS JSON, WSS<br/>cookie phiên + X-CSRF-Token" --> caddy
  caddy -- "HTTPS (mạng docker)" --> gateway
  gateway -- "/api/v1/auth, me, users, admin" --> identity
  gateway -- "/api/v1/tasks, archive, attachments,<br/>ws-ticket, server-key, replica, /ws" --> task
  gateway -- "/api/v1/admin/ledger" --> ledger
  task -- "/internal: authenticate, directory,<br/>access-log (X-Internal-Token)" --> identity
  identity -- "/internal: open-tasks-above,<br/>disconnect-user" --> task
  ledger -- "/internal: chain-head, verify-log" --> task
  ledger -- "/internal: authenticate" --> identity
  identity -- "SQL (identity_app)" --> mysql
  task -- "SQL (task_app)" --> mysql
  task --- vol
  ledger -- "JSON-RPC" --> anvil
  ledger --- vol
  task -- "HTTP API: add, pin, cat" --> ipfs
  fscript -- "GET /api/v1/replica/head<br/>(Bearer khóa follower)" --> caddy
  fscript -- "HTTP API: swarm connect, pin, cat" --> fipfs
  fipfs <-- "libp2p TCP 4001<br/>(chỉ node có swarm key)" --> ipfs

  classDef person fill:#08427b,stroke:#052e56,color:#fff
  classDef internal fill:#1168bd,stroke:#0b4884,color:#fff
  classDef store fill:#438dd5,stroke:#2e6295,color:#fff
  classDef external fill:#999,stroke:#6b6b6b,color:#fff
  class user person
  class spa,caddy,gateway,identity,task,ledger internal
  class ls,mysql,anvil,ipfs,vol store
  class fscript,fipfs external
```

| Container | Dữ liệu sở hữu | Ghi chú cho người bảo trì |
| --- | --- | --- |
| gateway | không | Không đọc DB, không đọc body. Thêm đường dẫn mới: sửa `server/src/gateway/routes.js` (tiền tố dài đứng trước) |
| identity | `users`, `refresh_tokens`, `access_logs`, `ip_bans`, `security_events`, `retired_user_keys` | Nơi DUY NHẤT kiểm phiên. Service khác chuyển Cookie sang `POST /internal/authenticate` |
| task | `tasks`, `task_members`, `task_feedbacks`, `submissions`, `attachments`, `messages`, `ws_tickets`, `task_events`, `task_event_chain_head`, `replica_bundles` | `task_app` chỉ INSERT, SELECT trên `task_events`, `replica_bundles`; trigger chặn sửa, xóa kể cả root |
| ledger | không có bảng | Chain tắt thì chỉ phần neo báo 503 `LEDGER_UNAVAILABLE` |
| IPFS node | các gói và file bản mã | IPFS tắt thì chỉ phần đóng gói báo 503 `REPLICA_UNAVAILABLE` |
| Ứng dụng web | `localStorage` | Khóa đã mở chỉ nằm trong bộ nhớ tab (`keyStore`), tải lại trang là phải mở lại |

Chi tiết tách service, API nội bộ, chế độ chạy: `docs/06 Kien truc microservice.md`. Deploy: `docs/07`.
Bản sao IPFS và follower: `docs/09 Ban sao phi tap trung.md`.

## 3. Mức 3: Thành phần

Mọi service chia **4 lớp** giống nhau. Mũi tên chỉ được đi từ trên xuống: luật `no-restricted-imports`
trong `eslint.config.js` báo lỗi khi import ngược chiều.

| Lớp | Chứa | Không được |
| --- | --- | --- |
| `present/` | Router HTTP, WebSocket, job hẹn giờ | Chứa luật nghiệp vụ |
| `application/` | Ca sử dụng `makeXxxService(deps)`, mô tả port trong `port/ports.js` | Biết MySQL, HTTP, express |
| `domain/` | Hàm thuần: quyền, luật trạng thái, kiểm chữ ký | Có I/O |
| `infra/` | Cài đặt port: `mysql/`, `http/`, `inprocess/`, `ipfs/`, `chain/`, `storage/` | Gọi ngược lên `application/` |

`wiring.js` của từng service tạo các adapter rồi truyền vào `makeXxxService`. `index.js` là cửa duy nhất
service khác được import (chế độ monolith).

### 3.1. task-service

```mermaid
flowchart TB
  subgraph present["present/"]
    routes["<b>http/*Routes.js</b><br/>tasks, taskAction, attachment, archive,<br/>auditAdmin, replica, serverKey,<br/>wsTicket, internal"]
    ws["<b>ws/</b><br/>server.js, pipeline.js (chặn tràn, IP),<br/>handlers: room, chat, history"]
    jobs["<b>jobs/</b><br/>overdue.js, replicaJob.js"]
  end

  subgraph application["application/"]
    taskService["<b>taskService</b><br/>giao việc, nhận, phản hồi, nộp,<br/>làm lại, đóng (kèm chatDigest)"]
    runner["<b>taskActionRunner</b><br/>NƠI DUY NHẤT đổi trạng thái:<br/>khóa dòng, kiểm, ghi, ký nhật ký"]
    receipts["<b>receipts</b><br/>ký biên nhận bằng khóa server"]
    attach["<b>attachmentService</b><br/>nhận, trả file bản mã"]
    chat["<b>chatService</b><br/>vào phòng, lưu tin, lịch sử"]
    ticket["<b>wsTicketService</b><br/>vé WS 30 giây gắn IP"]
    audit["<b>auditService</b><br/>kiểm chuỗi, xuất và so mốc neo"]
    replica["<b>replicaService</b><br/>đóng gói nhật ký, đưa lên IPFS"]
    overdue["<b>overdueService</b><br/>báo quá hạn"]
  end

  subgraph domain["domain/"]
    policy["<b>policy</b><br/>ai xem, ai làm gì ở trạng thái nào"]
    rules["<b>taskRules</b><br/>người nhận thông báo, lỗi trạng thái"]
    sig["<b>actionSignature, signingKeys</b><br/>kiểm chữ ký, khóa còn hiệu lực lúc ký"]
    rrules["<b>replicaRules</b><br/>có nên đóng gói, phát hiện rẽ nhánh"]
  end

  subgraph infra["infra/"]
    repo["<b>mysql/</b><br/>task, taskEvent, submission,<br/>attachment, message, wsTicket,<br/>replica Repository"]
    idport["<b>identity.js</b><br/>inprocess/ hoặc http/<br/>(theo TASKLEDGER_MODE)"]
    storage["<b>storage/fileStorage</b><br/>file bản mã trên đĩa"]
    ipfsc["<b>ipfs/ipfsClient</b>"]
    signer["<b>serverSigningKey</b><br/>khóa ký biên nhận, gói"]
    realtime["<b>realtime/</b><br/>phòng chat trong bộ nhớ,<br/>khóa phòng, xóa chat"]
  end

  shared[["<b>@taskledger/shared</b><br/>taskStateMachine, auditChain,<br/>actionSignature, replicaBundle..."]]

  routes --> taskService & attach & audit & replica & ticket
  ws --> chat & ticket
  jobs --> replica & overdue
  taskService --> runner
  runner --> receipts
  taskService & runner & chat & attach --> policy
  runner --> sig & rules
  replica --> rrules
  runner & taskService & chat & audit & replica & ticket --> repo
  taskService & chat & runner --> idport
  attach & replica --> storage
  replica --> ipfsc
  receipts & replica --> signer
  taskService & runner --> realtime
  runner & audit & replica -.-> shared

  classDef layer fill:#1168bd,stroke:#0b4884,color:#fff
  classDef dom fill:#2e7d32,stroke:#1b5e20,color:#fff
  classDef inf fill:#438dd5,stroke:#2e6295,color:#fff
  classDef sh fill:#999,stroke:#6b6b6b,color:#fff
  class routes,ws,jobs,taskService,runner,receipts,attach,chat,ticket,audit,replica,overdue layer
  class policy,rules,sig,rrules dom
  class repo,idport,storage,ipfsc,signer,realtime inf
  class shared sh
```

### 3.2. identity-service

```mermaid
flowchart TB
  subgraph present["present/http/"]
    authR["<b>authRoutes</b><br/>login, 2fa/verify, 2fa/setup,<br/>2fa/enable, password, refresh, logout"]
    meR["<b>meRoutes, usersRoutes</b><br/>khóa công khai, danh sách Nhân viên"]
    adminR["<b>adminUsersRoutes</b><br/>tài khoản, nhật ký truy cập,<br/>cấp lại khóa"]
    intR["<b>internalRoutes</b><br/>authenticate, directory/*,<br/>access-log, replica-profiles"]
  end
  subgraph application["application/"]
    authS["<b>authService</b><br/>mật khẩu, khóa sai, TOTP,<br/>phiên, xoay refresh token"]
    keyS["<b>keyService</b><br/>khóa công khai mã hóa + ký"]
    adminS["<b>adminService</b><br/>tạo, khóa, hạ cấp mật,<br/>cấp lại khóa"]
    dirS["<b>directoryService</b><br/>thông tin cho task-service"]
  end
  subgraph infra["infra/"]
    urepo["<b>mysql/ + sessionStore</b><br/>userRepository (cả khóa đã thôi dùng),<br/>accessLogRepository, phiên refresh"]
    sec["<b>security/</b><br/>passwordHasher (Argon2id),<br/>tokens (JWT), totp"]
    taskport["<b>task adapter</b><br/>inprocess/ hoặc http/:<br/>nhiệm vụ đang mở, ngắt WS"]
  end
  authR --> authS
  meR --> keyS & dirS
  adminR --> adminS
  intR --> authS & dirS
  authS & keyS & adminS & dirS --> urepo
  authS --> sec
  adminS --> taskport

  classDef layer fill:#1168bd,stroke:#0b4884,color:#fff
  classDef inf fill:#438dd5,stroke:#2e6295,color:#fff
  class authR,meR,adminR,intR,authS,keyS,adminS,dirS layer
  class urepo,sec,taskport inf
```

ledger-service cùng khuôn, nhỏ hơn: `present/http` (`/admin/ledger`), `present/jobs` (neo định kỳ),
`application/ledgerService`, `domain/anchorRules`, `infra/chain` (ethers, contract), `infra/http` (gọi
task, identity). Xem `server/src/ledger/README.md`.

### 3.3. Ứng dụng web (client)

```mermaid
flowchart TB
  app["<b>App.jsx</b><br/>định tuyến, RequireReady<br/>(chặn khi chưa đăng nhập,<br/>chưa thiết lập, chưa mở khóa)"]
  session["<b>session.jsx</b><br/>người dùng hiện tại, bước thiết lập"]
  pages["<b>pages/</b><br/>Login, Setup, Unlock, TaskList,<br/>AssignTask, TaskDetail, Archive,<br/>Admin*, Security, Overview"]
  tasks["<b>tasks/</b><br/>taskCrypto (ghép mã hóa + ký),<br/>receipts (biên nhận), integrityAudit"]
  wsP["<b>ws/WsProvider</b><br/>xin vé, mở WSS, chat"]
  api["<b>api/client.js</b><br/>axios, gắn X-CSRF-Token,<br/>tự refresh khi hết hạn"]
  crypto["<b>crypto/</b><br/>keys, ecies, symmetric, files,<br/>signing, keyStore, xss"]
  device["<b>deviceKeys.js</b><br/>bản bọc khóa trong localStorage"]
  shared[["<b>@taskledger/shared</b><br/>máy trạng thái, câu ký,<br/>hash nhật ký, biên nhận"]]

  app --> session & pages
  pages --> tasks & wsP & api
  tasks --> crypto & api & shared
  wsP --> crypto & api
  pages --> device
  device --> crypto

  classDef layer fill:#1168bd,stroke:#0b4884,color:#fff
  classDef sh fill:#999,stroke:#6b6b6b,color:#fff
  class app,session,pages,tasks,wsP,api,crypto,device layer
  class shared sh
```

## 4. Mức 4: Mã dùng chung (`shared/src/`)

Mọi câu được băm hay được ký dựng bằng **một hàm dùng chung** cho server, trình duyệt, follower và công
cụ khôi phục. Sửa định dạng ở đây là sửa cho tất cả, nên mọi file đều có test trong `shared/test/`.

| File | Việc | Ai dùng |
| --- | --- | --- |
| `canonicalJson.js` | JSON chuẩn hóa: khóa xếp chữ cái, không khoảng trắng | mọi hàm dưới |
| `taskStateMachine.js` | Bảng chuyển trạng thái T1–T7 | taskActionRunner, giao diện (hiện nút) |
| `taskHashes.js` | formHash, submissionHash, reasonHash | trình duyệt (trước khi ký), server (kiểm) |
| `actionSignature.js` | `buildActionStatement`: câu người dùng ký | trình duyệt ký, server và follower kiểm |
| `auditChain.js` | `computeTaskEventHash`, kiểm chuỗi | taskEventRepository, auditService, follower |
| `serverReceipts.js` | Câu biên nhận, mốc neo, `serverKeyIdFor` | receipts, auditService, trình duyệt |
| `replicaBundle.js` | Gói bản sao, kiểm gói, nối tiếp, chữ ký người làm | replicaService, follower |
| `replicaRestore.js` | Kiểm cả chuỗi gói, gộp gói | công cụ khôi phục |
| `wsSchemas.js` | Khung tin WebSocket (zod) | ws server, WsProvider |
| `constants.js`, `passwordPolicy.js`, `hash.js` | Hằng số, luật mật khẩu, SHA-256 | khắp nơi |

## 5. Sơ đồ tuần tự

Các sơ đồ dưới vẽ chế độ `services` (mỗi phần một tiến trình) vì nó lộ rõ ai gọi ai. Ở chế độ
`monolith`, mũi tên giữa các service là lời gọi hàm, thứ tự không đổi.

### 5.1. Một request đi qua hệ thống

Mọi API nghiệp vụ đều đi khuôn này. Đọc kỹ để hiểu vì sao khóa tài khoản có hiệu lực ngay ở mọi service.

```mermaid
sequenceDiagram
  autonumber
  participant B as Trình duyệt
  participant C as Caddy
  participant G as gateway
  participant T as task
  participant I as identity
  participant DB as MySQL

  B->>C: GET /api/v1/tasks (cookie access, refresh, csrf)
  C->>G: chuyển tiếp HTTPS
  G->>G: helmet, CSP, kiểm CSRF (chỉ với POST, PUT, PATCH, DELETE)
  G->>G: tra routes.js theo tiền tố, ghi đè X-Forwarded-For
  G->>T: chuyển tiếp nguyên request
  T->>I: POST /internal/authenticate (Cookie, X-Internal-Token)
  I->>I: giải JWT access
  I->>DB: phiên còn hiệu lực? tài khoản còn ACTIVE?
  I-->>T: { user: id, role, clearance } hoặc 401
  T->>DB: truy vấn theo quyền (scopeSql)
  T-->>G: 200 JSON (chỉ bản mã)
  G-->>C: thêm header no-store
  C-->>B: 200
```

- Task không tự giải JWT: chỉ identity giữ khóa JWT và bảng phiên.
- `/internal` không có trong `routes.js` nên trình duyệt không gọi tới được, và còn phải có
  `X-Internal-Token`.
- Service tin `X-Forwarded-For` chỉ khi request đến từ gateway (`platform/trustedProxy.js`).

### 5.2. Đăng nhập 2 bước và làm mới phiên

```mermaid
sequenceDiagram
  autonumber
  actor U as Người dùng
  participant B as Trình duyệt
  participant I as identity
  participant DB as MySQL
  participant A as Ứng dụng xác thực

  U->>B: nhập tên đăng nhập, mật khẩu
  B->>I: POST /auth/login (miễn CSRF, chỉ nhận JSON)
  I->>DB: tìm users, kiểm lock_until
  I->>I: Argon2id verify (sai tên vẫn băm giả để không lộ tên có thật)
  alt sai mật khẩu
    I->>DB: failed_login_count + 1, quá ngưỡng thì khóa tạm
    I-->>B: 401 BAD_CREDENTIALS
  else đúng, đã bật 2FA
    I-->>B: { next: TOTP, pre2faToken } (chưa có phiên)
    U->>A: đọc mã 6 số
    U->>B: nhập mã
    B->>I: POST /auth/2fa/verify (pre2faToken, mã)
    I->>DB: giải mã bí mật 2FA, kiểm mã, mã đã dùng thì từ chối (totp_last_step)
    I->>DB: lưu refresh token (băm)
    I-->>B: Set-Cookie access (JWT ngắn), refresh, csrf
  else đúng, chưa bật 2FA (tài khoản mới)
    I-->>B: { next: SESSION } nhưng mọi API nghiệp vụ trả SETUP_REQUIRED
    B->>B: chuyển tới /thiet-lap: đổi mật khẩu tạm, bật 2FA, tạo khóa (5.3)
  end

  Note over B,I: Sau đó, khi access hết hạn
  B->>I: POST /auth/refresh (cookie refresh)
  I->>DB: refresh còn hiệu lực? xoay: thu hồi cái cũ, cấp cái mới
  alt refresh cũ bị dùng lại (bị đánh cắp)
    I->>DB: thu hồi MỌI phiên của tài khoản, ghi REFRESH_TOKEN_REUSE
    I-->>B: 401
  else bình thường
    I-->>B: cookie access, refresh mới
  end
```

### 5.3. Tạo khóa trên thiết bị và mở khóa

Khóa bí mật **không bao giờ rời trình duyệt**. Server chỉ nhận hai khóa công khai.

```mermaid
sequenceDiagram
  autonumber
  actor U as Người dùng
  participant B as Trình duyệt (Web Crypto)
  participant LS as localStorage
  participant I as identity

  Note over U,I: Lần đầu (trang Thiết lập)
  U->>B: đặt mật khẩu khóa (khác mật khẩu đăng nhập)
  B->>B: sinh cặp ECDH P-256 (mã hóa) và ECDSA P-256 (ký)
  B->>B: PBKDF2-SHA256 310000 vòng, AES-GCM bọc hai khóa bí mật
  B->>LS: lưu bản bọc taskledger.deviceKeys.userId
  B->>I: PUT /me/keys { publicKey, signingPublicKey }
  I-->>B: 200 (gửi kèm khóa bí mật thì 400)

  Note over U,I: Mỗi lần mở trang (trang Mở khóa)
  B->>LS: đọc bản bọc
  alt không có (máy mới, đã xóa dữ liệu trình duyệt)
    B-->>U: thiết bị mới, không đọc được nhiệm vụ cũ, xin Quản trị viên cấp lại khóa
  else có
    U->>B: nhập mật khẩu khóa
    B->>B: giải bọc thành CryptoKey KHÔNG xuất được
    B->>B: keyStore giữ trong bộ nhớ tab, đăng xuất thì clear()
  end
```

### 5.4. Giao nhiệm vụ: mã hóa đầu cuối, chữ ký, nhật ký, biên nhận

Luồng quan trọng nhất. Mọi hành động khác (nhận, phản hồi, nộp, làm lại, hoàn thành, hủy) đi đúng
khuôn bước 8 tới 21: ký trên trình duyệt, server kiểm lại, một transaction, biên nhận.

```mermaid
sequenceDiagram
  autonumber
  actor L as Lãnh đạo
  participant B as Trình duyệt
  participant T as task
  participant I as identity
  participant DB as MySQL taskledger_task
  participant WS as Người nhận (WS)

  L->>B: nhập tiêu đề, mô tả, cấp mật, người nhận, hạn chót
  B->>I: GET /users/staff?minClearance=... (qua gateway)
  I-->>B: Nhân viên đủ cấp mật kèm khóa công khai
  B->>B: taskId = UUID, taskKey = AES-256-GCM mới
  B->>B: encTitle, encDescription = AES-GCM(taskKey)
  B->>B: bọc taskKey cho Lãnh đạo và từng người nhận (ECIES, gắn taskId, userId)
  B->>B: formHash = hash(bản mã, người nhận, cấp mật, hạn) bằng shared/taskHashes
  B->>B: ký buildActionStatement(taskId, create, actorId, formHash, signedAt) bằng khóa ECDSA
  B->>T: POST /tasks { bản mã, keyWraps, signature }
  T->>I: authenticate, rồi directory/candidate từng người (tồn tại? đủ cấp mật?)
  T->>T: policy: chỉ Lãnh đạo, cấp mật không vượt cấp của mình
  T->>T: tự tính lại formHash từ body (KHÔNG tin hash trình duyệt gửi)
  T->>I: khóa ký còn hiệu lực của Lãnh đạo lúc signedAt
  T->>T: kiểm chữ ký trên câu dựng lại, quá 5 phút thì từ chối
  rect rgb(235, 245, 255)
    Note over T,DB: MỘT transaction
    T->>DB: INSERT tasks, task_members (chỉ bản mã và keyWrap)
    T->>DB: SELECT task_event_chain_head FOR UPDATE
    T->>DB: INSERT task_events (prev_hash = đầu chuỗi, entry_hash = computeTaskEventHash)
    T->>DB: UPDATE đầu chuỗi
  end
  T->>T: ký biên nhận (eventId, entryHash...) bằng khóa server
  T-->>B: 201 { task, receipt }
  B->>B: kiểm chữ ký biên nhận, lưu vào localStorage
  T--)WS: thông báo realtime "có nhiệm vụ mới" (không có nội dung)
```

Kẻ gian bị chặn ở đâu (chi tiết: `docs/05` mục 3):

| Bước | Chặn được |
| --- | --- |
| 12 | Trình duyệt gian ký một nội dung, gửi bản mã khác |
| 13–14 | Server bị chiếm ghi hành động dưới tên người khác (không có khóa của họ) |
| 14 | Phát lại request đã ký (quá hạn 5 phút, cột `signature` UNIQUE) |
| 17–18 | Sửa, xóa, chèn nhật ký về sau: chuỗi hash đứt |
| 19–21 | Viết lại cả chuỗi: biên nhận người dùng giữ không còn khớp |

### 5.5. Nộp bài kèm file

```mermaid
sequenceDiagram
  autonumber
  actor S as Nhân viên
  participant B as Trình duyệt
  participant T as task
  participant FS as Volume task-uploads
  participant DB as MySQL

  S->>B: viết nội dung, chọn file
  B->>B: encryptFile: khóa file ngẫu nhiên, AES-GCM, sha256 của bản mã
  B->>B: encMeta = AES-GCM(taskKey, purpose) (KHÔNG có khóa file)
  B->>T: POST /attachments (multipart: bản mã, encMeta, purpose SUBMISSION)
  T->>T: chỉ Nhân viên, tối đa 10 MB, tự tính sha256
  T->>FS: ghi file tên ngẫu nhiên (storage_key)
  T->>DB: INSERT attachments (chưa gắn bài nộp)
  T-->>B: { id, sha256 }
  B->>B: sha256 server tính phải khớp sha256 trình duyệt tính
  B->>B: encContent = encryptForLeader(nội dung, tên file, khóa file) (ECIES tới Lãnh đạo)
  B->>B: submissionHash, ký câu hành động submit
  B->>T: POST /tasks/:id/submit { encContent, attachmentIds, signature }
  T->>T: taskActionRunner (như 5.4 bước 10 tới 18), IN_PROGRESS thành SUBMITTED
  T->>DB: INSERT submissions, gắn attachments, INSERT task_events (cùng transaction)
  T-->>B: { status: SUBMITTED, receipt }
```

Khóa file nằm trong `encContent`, chỉ mở được bằng khóa bí mật của Lãnh đạo. Thành viên khác có khóa
nhiệm vụ nhưng không đọc được bài nộp hay file: bảo đảm bằng mật mã, không chỉ bằng kiểm quyền ở server.
File đính kèm vào form giao (TASK_FORM) thì ngược lại: khóa file nằm trong `encMeta` bọc bằng khóa nhiệm
vụ, để mọi người được giao đều mở được.

### 5.6. Chat realtime và kết thúc nhiệm vụ

```mermaid
sequenceDiagram
  autonumber
  participant B as Trình duyệt
  participant T as task (REST)
  participant W as task (WebSocket)
  participant DB as MySQL

  B->>T: GET /ws-ticket (cookie phiên)
  T->>DB: INSERT ws_tickets (SHA-256 của vé, IP, hết hạn sau 30 giây)
  T-->>B: vé
  B->>W: mở wss://.../ws?ticket=vé
  W->>DB: giành vé: đánh dấu used_at nếu chưa dùng, chưa hết hạn (dùng một lần)
  W->>W: so IP lúc xin vé, khác IP thì từ chối (vé đã bị đốt, kẻ lấy vé không thử lại được)
  W->>W: hỏi identity: tài khoản còn hoạt động? (đọc lại, không tin vé)
  W-->>B: kết nối mở
  B->>W: room.join taskId
  W->>W: canViewTask (đọc lại quyền MỖI LẦN join), nhiệm vụ chưa kết thúc
  W-->>B: room.joined
  B->>B: ct, iv = AES-GCM(taskKey, tin), AAD = taskId, người gửi, ts, nonce
  B->>W: chat.send { ct, iv, ts, nonce }
  W->>W: pipeline: giới hạn tốc độ, kích thước, đóng dấu senderId từ phiên
  W->>DB: INSERT messages (chỉ bản mã)
  W--)B: chat.message tới mọi người trong phòng

  Note over B,DB: Lãnh đạo bấm Hoàn thành (hay Hủy)
  B->>T: POST /tasks/:id/complete { signature }
  T->>W: khóa phòng (không nhận tin mới)
  T->>DB: đọc mọi tin, chatDigest = hash các ct, iv theo thứ tự
  rect rgb(235, 245, 255)
    Note over T,DB: MỘT transaction
    T->>DB: DELETE messages của nhiệm vụ
    T->>DB: UPDATE tasks COMPLETED, chat_digest
    T->>DB: INSERT task_events (dataHash = chatDigest)
  end
  T--)B: chat.purged
  T-->>B: { status, chatDigest, chatCount, receipt }
```

Vì sao chat ở lại task-service: xóa chat và đóng nhiệm vụ phải nằm chung một transaction. Lỗi giữa chừng
thì chat còn nguyên, không có nhiệm vụ "đã đóng mà chat chưa xóa".

### 5.7. Máy trạng thái của nhiệm vụ

Bảng gốc: `shared/src/taskStateMachine.js` (server kiểm, giao diện dùng để hiện nút).

```mermaid
stateDiagram-v2
  [*] --> ASSIGNED: T1 create (Lãnh đạo)
  ASSIGNED --> IN_PROGRESS: T2 accept (người nộp)
  ASSIGNED --> ASSIGNED: T3 feedback (thành viên)
  IN_PROGRESS --> IN_PROGRESS: T3 feedback (thành viên)
  IN_PROGRESS --> SUBMITTED: T4 submit (người nộp)
  SUBMITTED --> IN_PROGRESS: T5 rework (Lãnh đạo)
  SUBMITTED --> COMPLETED: T6 complete (Lãnh đạo)
  ASSIGNED --> CANCELLED: T7 cancel (Lãnh đạo)
  IN_PROGRESS --> CANCELLED: T7 cancel
  SUBMITTED --> CANCELLED: T7 cancel
  COMPLETED --> [*]
  CANCELLED --> [*]
```

Mỗi mũi tên là đúng một dòng trong `task_events`. Kết thúc (COMPLETED, CANCELLED) thì chat bị xóa, nhiệm
vụ vào Kho lưu trữ.

### 5.8. Kiểm toàn vẹn: chuỗi hash, mốc neo, chain

```mermaid
sequenceDiagram
  autonumber
  actor A as Quản trị viên
  participant B as Trình duyệt
  participant T as task
  participant Lg as ledger
  participant DB as MySQL
  participant CH as Anvil (AnchorRegistry)

  A->>B: Kiểm cả chuỗi
  B->>T: GET /admin/task-events/verify
  T->>DB: đọc task_events theo id
  T->>T: tính lại từng entry_hash, so prev_hash với dòng trước
  T-->>B: liền mạch, hoặc ĐỨT ở dòng N

  Note over Lg,CH: Mỗi 10 phút (hoặc nút Neo ngay)
  Lg->>T: GET /internal/ledger/chain-head
  T-->>Lg: lastEventId, eventCount, entryHash
  Lg->>CH: anchor(lastEventId, eventCount, entryHash) bằng ví server
  CH->>CH: chỉ nhận mốc có lastEventId lớn hơn mốc trước

  A->>B: Kiểm với chain
  B->>Lg: GET /admin/ledger/verify
  Lg->>CH: đọc mọi mốc
  Lg->>T: POST /internal/ledger/verify-log (danh sách mốc)
  T->>DB: entry_hash của từng dòng được neo
  T-->>Lg: khớp hoặc lệch ở mốc nào
  Lg-->>B: kết quả
```

Viết lại một dòng cũ rồi tính lại cả chuỗi cho liền vẫn bị bắt: mốc trên chain giữ hash cũ, và contract
không cho sửa mốc.

### 5.9. Bản sao phi tập trung: đóng gói, follower, khôi phục

```mermaid
sequenceDiagram
  autonumber
  participant T as task (replicaService)
  participant DB as MySQL
  participant I as identity
  participant P as IPFS server
  participant F as follower script
  participant FP as IPFS follower

  Note over T,P: Mỗi 10 phút nếu có dòng nhật ký mới
  T->>DB: replica_bundles: gói cuối (seq, lastEventId, lastEntryHash)
  T->>DB: tối đa 500 dòng sau đó + ảnh chụp nhiệm vụ liên quan (một snapshot nhất quán)
  T->>T: planReplicaBundle: dòng nối gói cũ? không thì REPLICA_FORK, dừng
  T->>I: findReplicaProfiles (chỉ cột công khai, không mật khẩu, 2FA)
  T->>P: add + pin từng file bản mã (SHA-256 sai thì HASH_MISMATCH, không đưa)
  T->>T: dựng gói (prevCid, prevEntryHash, contentHash), ký bằng khóa server
  T->>T: tự kiểm bằng verifyReplicaBundle (hàm của follower)
  T->>P: add + pin gói, nhận CID
  T->>DB: INSERT replica_bundles (chỉ thêm)

  Note over F,FP: Mỗi 5 phút, ở máy bên khác
  F->>T: GET /api/v1/replica/head (Bearer khóa follower)
  T-->>F: seq, cid, ipfsPeerId
  F->>FP: swarm connect tới node server (cổng 4001)
  F->>FP: cat các gói còn thiếu, lần ngược theo prevCid
  FP->>P: kéo khối qua libp2p (chỉ node có swarm key)
  F->>F: kiểm: chuỗi hash, chữ ký server (khóa đã ghi nhớ), nối tiếp,
  F->>F: chữ ký người làm, khóa ký từng người không bị đổi lén
  F->>FP: pin từng file, đọc lại, so SHA-256
  F->>FP: pin gói (KHÔNG BAO GIỜ unpin)
  alt sai bất cứ thứ gì
    F->>F: ghi cảnh báo (FORK, BAD_SIGNATURE, USER_KEY_SWAPPED...), ngừng nhận, giữ bản cũ
  end
```

Khôi phục khi máy chủ mất dữ liệu (`npm run replica:restore`, quy trình ở `docs/07` mục 12):

```mermaid
sequenceDiagram
  autonumber
  actor Op as Người vận hành
  participant R as replica-restore.js
  participant FP as IPFS (follower)
  participant DB as MySQL MỚI
  participant FS as Thư mục upload

  Op->>R: --state file trạng thái follower [--admin admin] [--dry-run]
  R->>FP: cat từng gói theo thứ tự trong file trạng thái
  R->>R: verifyReplicaSequence: kiểm HẾT trước khi ghi, một gói sai là dừng
  R->>DB: database phải trống nhật ký (không trộn hai lịch sử)
  R->>FP: cat từng file theo CID, so SHA-256
  R->>FS: ghi file đúng storage_key cũ
  R->>DB: identity: tài khoản (mật khẩu ngẫu nhiên không ai biết), khóa đã thôi dùng
  R->>DB: task (một transaction): nhật ký giữ nguyên id, hash, đầu chuỗi, nhiệm vụ, sổ gói
  R->>DB: kiểm lại cả chuỗi vừa ghi
  R-->>Op: xong, việc tiếp: cấp mật khẩu tạm, người dùng bật lại 2FA
```

## 6. Giữ sơ đồ đúng khi sửa code

Sơ đồ sai còn tệ hơn không có. Khi sửa code, sửa sơ đồ trong **cùng commit**:

| Bạn sửa | Cập nhật |
| --- | --- |
| Thêm service, container, volume, cổng (`docker-compose.yml`) | Mục 2 (sơ đồ và bảng) |
| Thêm tiền tố API (`gateway/routes.js`) hay API `/internal` | Mũi tên mục 2, bảng `docs/06` mục 3 |
| Thêm file trong `application/`, `domain/`, `infra/` | Mục 3 của service đó |
| Thêm hay đổi hàm trong `shared/src/` | Mục 4 |
| Đổi thứ tự kiểm, transaction, định dạng câu ký | Sơ đồ tuần tự ở mục 5 |
| Đổi `taskStateMachine.js` | Mục 5.7 |

Cách xem trước khi commit: mở file này trong VS Code, bấm `Ctrl+Shift+V` (cần tiện ích Markdown có hỗ trợ
Mermaid, ví dụ "Markdown Preview Mermaid Support"), hoặc dán từng khối vào https://mermaid.live.
