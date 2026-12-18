# server/src/ledger

Phần **ledger** (GĐ3 microservice): neo đầu chuỗi nhật ký nhiệm vụ lên contract `AnchorRegistry` trên chain **Anvil**. Chia 4 lớp như `identity/` và `task/` (xem `server/src/platform/README.md`).

## Vì sao có phần này

File mốc neo (GĐ7, `task/application/auditService.js`) chỉ có tác dụng nếu Quản trị viên **nhớ** xuất định kỳ và **cất ở nơi khác**. Phần ledger tự động hóa việc đó: cứ vài phút server ghi `(lastEventId, eventCount, entryHash)` của dòng nhật ký cuối lên chain. Contract chỉ cho **thêm**, `lastEventId` phải tăng dần, không có hàm sửa hay xóa.

Sau đó, ai viết lại lịch sử trong MySQL (kể cả có root và đã tính lại cả chuỗi hash) thì hash của dòng đã neo sẽ lệch với mốc trên chain. Nút "Kiểm với chain" (trang "Toàn vẹn nhật ký") so **mọi** mốc với database.

Chain chỉ làm **nhân chứng**. Nó không giữ luật nghiệp vụ, không có ví trong trình duyệt, không có trạng thái `PENDING_CHAIN` như bản v1 (`docs/05 Thiet ke ban tap trung.md` mục 1 giải thích vì sao bỏ cách đó). Chain tắt thì nhiệm vụ vẫn chạy bình thường, chỉ việc neo báo lỗi 503.

## Các lớp

| Lớp         | File                                | Việc                                                                                                    |
| ----------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------- |
| domain      | `domain/anchorRules.js`             | `planAnchor` (có nên neo không), `compareAnchor` (một mốc khớp database không), `summarizeVerification` |
| application | `application/ledgerService.js`      | `anchorNow` (gộp lời gọi chồng nhau thành một giao dịch), `getOverview`, `verifyAgainstChain`           |
| port        | `application/port/ports.js`         | `TaskLog` (hỏi phần nhiệm vụ), `AnchorRegistry` (contract)                                              |
| infra       | `infra/chain/anchorRegistry.js`     | ethers: ví server, nạp tiền giả trên Anvil, triển khai contract, đổi lỗi thành 503/409                  |
| infra       | `infra/inprocess/taskLog.js`        | gọi `ledgerHooks` của `task/index.js`                                                                   |
| present     | `present/http/ledgerAdminRoutes.js` | `GET /admin/ledger`, `POST /admin/ledger/anchor`, `GET /admin/ledger/verify` (chỉ ADMIN)                |
| present     | `present/jobs/anchorJob.js`         | neo định kỳ, `LEDGER_ANCHOR_INTERVAL_MINUTES` (mặc định 10, `0` là tắt)                                 |

Phần ledger **không có bảng MySQL nào**: sổ của nó là contract. Chiều phụ thuộc chỉ một chiều: ledger hỏi task, task không biết gì về ledger.

## Chạy

```
docker compose up -d anvil      # hoặc npm run db:up (bật cả MySQL và Anvil)
```

Lần neo đầu tiên server tự:

1. sinh ví vào `server/keys/ledger-wallet.key` (đổi bằng `LEDGER_WALLET_KEY_FILE`);
2. nạp 100 ETH giả cho ví bằng `anvil_setBalance` (chỉ trên Anvil, chainId 31337);
3. triển khai contract, ghi địa chỉ vào `server/keys/ledger-deployment.json`.

Contract biên dịch sẵn trong `contracts/build/AnchorRegistry.json`. Sửa `contracts/src/AnchorRegistry.sol` thì chạy `npm run contracts:build`.

## Sự cố thường gặp

| Hiện tượng                                            | Nguyên nhân, cách xử lý                                                                                                                              |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| 503 `LEDGER_UNAVAILABLE`                              | Anvil chưa chạy: `docker compose up -d anvil`. Sai địa chỉ: kiểm `LEDGER_RPC_URL`                                                                    |
| Log "Contract cũ ... không còn trên chain"            | Chain đã bị xóa trắng (`docker compose down -v`). Server tự triển khai contract mới; mốc cũ mất theo chain                                           |
| 409 `LEDGER_WRONG_WALLET`                             | Mất file ví nhưng còn file triển khai: ví mới không được neo vào contract cũ. Nếu chấp nhận bắt đầu sổ mới, xóa `server/keys/ledger-deployment.json` |
| "Kiểm với chain" báo lệch ngay sau `npm run db:reset` | Đúng như thiết kế: database mới không còn các dòng đã neo. `db:reset` dùng `down -v` nên thường xóa luôn chain; nếu không, xóa volume `anvil-data`   |

## Giới hạn

Anvil vẫn chạy trên **chính máy chủ**, nên người chiếm được cả máy có thể xóa trắng chain. Khi đó các mốc biến mất (bị phát hiện vì contract đổi địa chỉ và mất lịch sử), nhưng không bịa được mốc khớp với lịch sử đã sửa ở thời điểm cũ. Muốn chống cả việc đó thì trỏ `LEDGER_RPC_URL` tới một chain do bên khác giữ (testnet công khai); code không đổi, chỉ phải tự nạp phí cho ví.
