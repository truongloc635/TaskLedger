# server/src/platform

Những thứ **mọi phần** của server đều cần mà không thuộc nghiệp vụ nào. Giống module `common-web` của chat-system.

| File              | Có gì                                                                                                                                                                |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `config.js`       | Đọc `.env` ở thư mục gốc, thiếu biến bắt buộc thì dừng ngay                                                                                                          |
| `pool.js`         | `createDatabase`: tạo kết nối MySQL (`query`, `withTransaction` kèm `afterCommit`, `ping`). GĐ2c: mỗi phần gọi với schema, tài khoản riêng trong `infra/mysql/db.js` |
| `errors.js`       | `appError(loại, code, message)`: lỗi nghiệp vụ không gắn mã HTTP, dùng ở domain và application                                                                       |
| `jwkSchema.js`    | Schema zod khóa công khai P-256 dạng JWK, dùng chung                                                                                                                 |
| `trustedProxy.js` | GĐ4: service tin `X-Forwarded-For` từ gateway cùng máy (`loopback`) hay trong mạng docker (`private`)                                                                |
| `http.js`         | `httpError`, `asyncHandler`, `errorHandler`: mọi lỗi trả dạng `{ error: { code, message } }`                                                                         |

**Luật:** `platform/` không được import bất cứ thứ gì khác trong `server/src` (ESLint chặn). Nếu `platform` mà gọi ngược vào `auth` hay `tasks` thì nó không còn "dùng chung" được nữa: tách service ra là kéo theo cả phần kia.

## Hướng chia lớp của server (bản microservice)

Server đang được chia lại theo cách của chat-system, làm dần từng bước:

| Bước | Việc                                                                                 |
| ---- | ------------------------------------------------------------------------------------ |
| 1a   | Tách `platform/`, đặt luật ESLint cho chiều phụ thuộc (xong)                         |
| 1b   | Chuyển phần tài khoản, phiên, phân quyền vào `identity/` (xong)                      |
| 1c   | Chuyển phần nhiệm vụ, nhật ký, chat vào `task/` (xong)                               |
| 1d   | Bỏ `integrations/`: hai phần chỉ nói chuyện với nhau qua **port** (xong)             |
| 3    | Thêm phần `ledger/`: neo đầu chuỗi nhật ký lên chain Anvil (xong)                    |
| 2a   | API nội bộ `/internal`, adapter `infra/http` song song `infra/inprocess` (xong)      |
| 2b   | Tách tiến trình: gateway HTTPS + 3 service (`server/src/gateway`) (xong)             |
| 2c   | Mỗi service một schema, một tài khoản MySQL (`database/08_split_schemas.sql`) (xong) |
| 4    | Chạy cả hệ trong docker compose, sơ đồ C4-2 trong `docs/diagrams/TaskLedger-next-ai.drawio` (xong) |

Mỗi phần (`identity/`, `task/`) có 4 lớp:

```
domain/        luật nghiệp vụ thuần: không biết express, MySQL, WebSocket
application/   use case: kiểm quyền, mở transaction, gọi domain
  port/        "tôi cần lấy X từ bên ngoài": chỉ mô tả hàm, không cài đặt
infra/         cài đặt port: truy vấn MySQL, gọi HTTP, ...
present/       cửa vào: route express, WebSocket, job chạy định kỳ
```

Chiều phụ thuộc chỉ đi **từ ngoài vào trong**: `present → application → domain`, `infra → application/port`. Vì sao: luật nghiệp vụ (domain) là phần ít đổi nhất và quan trọng nhất. Nó không phụ thuộc gì thì test được mà không cần database, và đổi MySQL hay đổi cách gọi service khác không phải sửa luật.

**Hai cách chạy (GĐ2):** `TASKLEDGER_MODE=monolith` (mặc định, `npm run dev`) chạy mọi phần trong một tiến trình, adapter `infra/inprocess` gọi hàm. `TASKLEDGER_MODE=services` (`npm run dev:services`) chạy gateway và mỗi phần một tiến trình, adapter `infra/http` gọi API nội bộ. Mỗi phần có một file chọn adapter (`task/infra/identity.js`, `identity/infra/taskContext.js`, `ledger/infra/adapters.js`); route và use case không biết mình đang chạy kiểu nào. Dùng chung cho bản tách: `internalHttp.js` (client và khóa nội bộ), `remoteAuth.js` (requireAuth hỏi identity), `serviceApp.js` (khung app của service), `csrf.js`.

`identity/` và `task/` không được import thẳng của nhau. Cần gì của bên kia thì khai báo port, rồi cài bằng adapter trong `infra/inprocess/` (gọi hàm trong cùng process). Đến bước tách service (GĐ2) chỉ cần thay adapter đó bằng adapter gọi HTTP, code nghiệp vụ không đổi.

Các luật trên nằm trong `eslint.config.js` ở thư mục gốc, chạy `npm run lint` để kiểm.
