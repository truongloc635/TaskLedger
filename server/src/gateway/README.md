# server/src/gateway

Gateway của bản **chạy tách** (GĐ2 microservice). Đây là cửa duy nhất trình duyệt nhìn thấy, ở `https://localhost:8443` như bản chạy chung, nên client không phải đổi gì.

```
trình duyệt ──HTTPS 8443──> gateway ──HTTP 127.0.0.1──> identity-service :8601
                               │                          task-service     :8602  (+ WebSocket /ws)
                               │                          ledger-service   :8603
                               └─ /api/v1/health hỏi /internal/health của cả ba
```

| File        | Việc                                                                                                         |
| ----------- | ------------------------------------------------------------------------------------------------------------ |
| `routes.js` | Bảng đường dẫn → service. Tiền tố dài đứng trước. `/internal` không có trong bảng                            |
| `proxy.js`  | Chuyển tiếp REST (pipe body, ghi đè `X-Forwarded-For`) và WebSocket (nối hai socket sau khi service trả 101) |
| `app.js`    | helmet và CSP, `no-store`, CSRF, health gộp, rồi chuyển tiếp                                                 |
| `main.js`   | Server HTTPS, chuyển `/ws` sang task-service                                                                 |

**Gateway không biết nghiệp vụ.** Nó không đọc database, không đọc body, không kiểm ai đăng nhập. ESLint chặn gateway import `identity/`, `task/`, `ledger/`.

Việc kiểm đăng nhập do từng service tự làm: task-service và ledger-service hỏi identity-service qua `POST /internal/authenticate` (`platform/remoteAuth.js`). Cách này giữ gateway mỏng, và service không phải tin một header danh tính mà tiến trình nào trên máy cũng tự đặt được.

## Chạy

```
npm run dev:services     # gateway + 3 service + client
```

Chạy trong docker (GĐ4): `npm run services:up`. Khi đó gateway phục vụ luôn giao diện đã build (`CLIENT_DIST_DIR`) ở https://localhost:8443, đường dẫn không phải `/api` trả `index.html`. Sơ đồ: trang C4-2 Container của `docs/diagrams/TaskLedger-next-ai.drawio`.

Cần `INTERNAL_SERVICE_TOKEN` trong `.env` (`npm run env:init` tự sinh). `npm run dev` vẫn chạy bản gộp một tiến trình như cũ; test của bản gộp không đổi, test của bản tách nằm ở `server/test/services.test.js`.

## API nội bộ

| Service     | Đường dẫn                                                                                               | Ai gọi           |
| ----------- | ------------------------------------------------------------------------------------------------------- | ---------------- |
| identity    | `POST /internal/authenticate`, `/internal/directory/*`, `POST /internal/access-log`                     | task, ledger     |
| task        | `/internal/identity/*` (chặn hạ cấp mật, ngắt chat), `/internal/ledger/*` (đầu chuỗi, hash, kiểm chuỗi) | identity, ledger |
| mọi service | `GET /internal/health`                                                                                  | gateway          |

Mọi API nội bộ yêu cầu header `X-Internal-Token` và trả `{ result }`. Lỗi được chuyển nguyên mã, ví dụ identity trả 409 `SESSION_USER_CHANGED` thì trình duyệt cũng nhận 409 đó từ task-service.
