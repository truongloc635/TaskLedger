# server/src/chain: tích hợp blockchain phía server (gói M04)

Server làm việc với contract TaskLedger (M03) qua `ethers`:

- đăng ký ví người dùng lên chain;
- xác minh giao dịch người dùng gửi về;
- nghe sự kiện;
- đối soát để database luôn khớp blockchain.

Blockchain là nguồn sự thật (BR-09): database chỉ đổi trạng thái sau khi giao dịch đã nằm trên chain, và chỉ qua `applyChainEvent` của M05.

| File                  | Việc                                                                                                                      | Yêu cầu |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------- | ------- |
| `provider.js`         | Kết nối node (`CHAIN_RPC_URL`), contract chỉ đọc, `registrarContract` ký bằng `REGISTRAR_PRIVATE_KEY`; `useChainForTests` | R01     |
| `registrar.js`        | `syncMember(userId)`: ghi vai trò, cấp mật lên contract; hàng đợi giao dịch chống trùng nonce                             | R02     |
| `verifier.js`         | `verifyTx(txHash, expected)`, `decodeTaskEvent`                                                                           | R04     |
| `expectedDataHash.js` | `dataHash` kỳ vọng của từng hành động, lấy từ database; dùng chung cho `confirm-tx` và listener                           | R04–R06 |
| `listener.js`         | Đọc `TaskEvent` định kỳ (2 giây), áp dụng lần lượt theo thứ tự trên chain                                                 | R06     |
| `reconcile.js`        | Chạy lúc khởi động: áp dụng sự kiện bỏ lỡ, sửa nhiệm vụ và ví lệch theo chain, ghi log                                    | R07     |

Ngoài thư mục này:

- `routes/wallet.js`: `GET /wallet/nonce`, `POST /wallet/link` (R03).
- `routes/taskChain.js`: `POST /tasks/:id/confirm-tx` (R05), `GET /tasks/:id/chain-history` (R09).
- `jobs/pendingChainCleanup.js`: mỗi phút xóa nhiệm vụ `PENDING_CHAIN` quá 15 phút (R08).

## API

| Method | Endpoint                   | Ai gọi               | Ghi chú                                                                                           |
| ------ | -------------------------- | -------------------- | ------------------------------------------------------------------------------------------------- |
| GET    | `/wallet/nonce`            | Lãnh đạo, Nhân viên  | Trả `nonce` (16 byte hex), `message` cần ký, `expiresInSeconds` = 300                             |
| POST   | `/wallet/link`             | Lãnh đạo, Nhân viên  | `{ address, signature }` → `{ wallet, chainTxHash }`                                              |
| POST   | `/tasks/:id/confirm-tx`    | Người vừa ký         | `{ txHash, action }` → `{ applied, status, duplicate, chainTaskId }`                              |
| GET    | `/tasks/:id/chain-history` | Ai xem được nhiệm vụ | `{ items: [{ action, actorWallet, actorName, block, at, txHash, dataHash }] }`, đọc thẳng từ node |

`POST /wallet/link` dùng nonce mới nhất còn hạn của người gọi. Thông điệp ký đúng mục 10.1: `Liên kết ví với tài khoản {username} trên TaskLedger. Nonce: {nonce}`.

### Mã lỗi (cho M07)

| HTTP | Mã                                                                    | Khi nào                                                       |
| ---- | --------------------------------------------------------------------- | ------------------------------------------------------------- |
| 400  | `NONCE_EXPIRED`                                                       | Nonce hết hạn, đã dùng, hoặc chưa xin                         |
| 400  | `BAD_SIGNATURE`                                                       | Chữ ký không phải của ví khai báo, hoặc ký sai thông điệp     |
| 409  | `WALLET_TAKEN`                                                        | Ví đã thuộc tài khoản khác (tiêu chí 4)                       |
| 409  | `WALLET_ALREADY_LINKED`                                               | Tài khoản đã có ví khác; đổi ví phải nhờ Quản trị viên        |
| 400  | `WALLET_REQUIRED`                                                     | Chưa liên kết ví mà gọi `confirm-tx`                          |
| 422  | `TX_NOT_FOUND`                                                        | Chờ 10 giây vẫn không có receipt                              |
| 422  | `TX_FAILED`                                                           | Giao dịch revert (status = 0)                                 |
| 422  | `NO_TASK_EVENT`, `MULTIPLE_EVENTS`                                    | Không phải giao dịch của contract hệ thống, hoặc giao dịch lạ |
| 422  | `ACTION_MISMATCH`, `ACTOR_MISMATCH`, `TASK_MISMATCH`, `HASH_MISMATCH` | Giao dịch không đúng cái server đang chờ                      |
| 422  | `INVALID_TRANSITION`, `CHAT_DIGEST_MISMATCH`                          | Từ `applyChainEvent` (M05)                                    |
| 503  | `CHAIN_UNAVAILABLE`                                                   | Node tắt hoặc chưa deploy                                     |

## Giá trị kỳ vọng khi xác minh

Lấy từ database, **không bao giờ lấy từ body**:

| Hành động        | `actor`                                             | `taskId`               | `dataHash`                                                      |
| ---------------- | --------------------------------------------------- | ---------------------- | --------------------------------------------------------------- |
| Create           | ví người gọi (listener: ví Lãnh đạo trong database) | bỏ qua (chain vừa cấp) | `form_hash`                                                     |
| Accept           | ví người gọi                                        | `chain_task_id`        | 32 byte 0                                                       |
| Feedback         | ví người gọi                                        | `chain_task_id`        | một trong các `reason_hash` người đó đã gửi                     |
| Submit           | ví người gọi                                        | `chain_task_id`        | một trong các `content_hash` bài nộp                            |
| Rework           | ví người gọi                                        | `chain_task_id`        | không kiểm: lý do làm lại không lưu ở bảng nào                  |
| Complete, Cancel | ví người gọi                                        | `chain_task_id`        | `applyChainEvent` tự tính `chatDigest` trong transaction rồi so |

## Chạy

- **`npm run dev`** bật node, deploy, rồi chạy server. Lúc khởi động, server chạy reconcile, sau đó bật listener và job dọn dẹp.
- **Node Hardhat bật lại thì mất toàn bộ chain.** Phải chạy `npm run db:reset` để reset cả MySQL, hoặc chạy Hardhat với file trạng thái.
  - Nếu quên: reconcile thấy `formHash` của nhiệm vụ trong database khác trên chain thì **bỏ qua, không ghi đè**, và in lỗi `có thể node đã khởi động lại`.
- **Test tự bật một node Hardhat riêng** ở cổng trống (`test/chainHelpers.js`), deploy contract mới, tắt khi xong. Không cần bật node trước.

## Tiêu chí nghiệm thu

| #   | Tiêu chí                                                                                         | Test                                                                                                        |
| --- | ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| 1   | Giao dịch giả bị từ chối: actor khác người gọi, dataHash khác, contract khác, giao dịch thất bại | `chainVerifier.test.js`: 4 test "Nghiệm thu 1"; `chainTaskFlow.test.js`: 2 test "Nghiệm thu 1 qua API"      |
| 2   | confirm-tx và listener cùng nhận một sự kiện: trạng thái chỉ đổi một lần                         | `chainTaskFlow.test.js` "Nghiệm thu 2": chạy song song, rồi chạy ngược thứ tự                               |
| 3   | Sửa tay `status` trong MySQL rồi khởi động lại: reconcile đưa về đúng chain                      | `chainTaskFlow.test.js` "Nghiệm thu 3" (gọi `reconcileWithChain()`, đúng việc `index.js` làm khi khởi động) |
| 4   | Liên kết ví đã thuộc tài khoản khác trả 409                                                      | `wallet.test.js`: 2 test "Nghiệm thu 4" (tuần tự và đồng thời)                                              |

## Khác với tài liệu

- **Listener đọc định kỳ bằng `queryFilter`** (mỗi 2 giây), không dùng `contract.on`.
  - Lý do: xử lý đúng thứ tự trên chain; lỗi một vòng thì vòng sau đọc lại đúng đoạn đó; test gọi được đúng một vòng.
- **Listener kiểm thêm người ký của Create** phải là ví Lãnh đạo trong database. `applyChainEvent` không kiểm actor, nên thiếu bước này thì ai lấy được `formHash` tự tạo nhiệm vụ trên chain là "xác nhận" hộ được.
- **Reconcile đọc từ block deploy** (`deployBlock` trong `shared/contract.json`), không phải block 0.
- **Reconcile làm thêm 2 việc:**
  - đồng bộ lại vai trò, cấp mật của mọi ví: chữa trường hợp Quản trị viên đổi tài khoản đúng lúc node tắt (`syncMember` trả 503 nhưng database đã đổi);
  - bỏ qua, không ghi đè nhiệm vụ có `formHash` khác trên chain.
- **`POST /wallet/link` không cho đổi sang ví khác** (409 `WALLET_ALREADY_LINKED`). Contract đã ghi ví cũ vào các nhiệm vụ đang mở, ví mới không ký được cho chúng.
- **Tài khoản LOCKED** (khóa vì đoán sai mật khẩu) **vẫn giữ quyền trên chain.** Chỉ DISABLED và ADMIN thành None, đúng R02.
- **Rework không kiểm `dataHash`**, vì lý do làm lại không được lưu ở bảng nào (M05 đăng thẳng vào chat).

## Giới hạn đã biết

- **Một server, một registrar.** Hàng đợi nonce nằm trong bộ nhớ. Chạy nhiều server thì cần một tiến trình registrar riêng.
- **Listener không chờ thêm block xác nhận.** Hardhat không bao giờ đảo block, nhưng mạng thật nên chờ vài block trước khi áp dụng.
- **`syncMember` lỗi giữa chừng thì database đã đổi mà chain chưa.** Người gọi nhận 503. Reconcile ở lần khởi động sau sẽ sửa.
