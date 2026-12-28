# Thiết kế bản tập trung (nhánh `feature/A-tap-trung`)

Tài liệu này ghi lại thay đổi lớn nhất so với hồ sơ `.docx`: **bỏ blockchain**. Các file `.docx` trong `docs/` được giữ nguyên làm hồ sơ gốc. Chỗ nào hồ sơ gốc khác với code, code và tài liệu này là chuẩn.

Bản blockchain cũ vẫn xem được ở tag `v1-blockchain` (và nhánh `archive/blockchain-v1`).

## 1. Vì sao bỏ blockchain

Bản cũ dùng một chain Hardhat chạy trên chính máy chủ làm "sổ ghi lịch sử không sửa được". Khi làm thật thì gặp ba vấn đề:

1. **Không thêm được niềm tin.** Chain do chính tổ chức chạy, trên chính máy chủ đó. Ai chiếm được máy chủ thì cũng chiếm được node và khóa registrar. Chain chỉ thật sự chống sửa khi có nhiều bên độc lập cùng giữ sổ, và đồ án không có điều kiện đó.
2. **Phức tạp mà không đáng.** Mỗi hành động phải đi 4 bước: lưu bản mã, ký giao dịch bằng ví, chờ đào block, báo `txHash` về server. Kèm theo là ví trong trình duyệt, nạp phí gas, trạng thái `PENDING_CHAIN`, job dọn nhiệm vụ treo, `reconcile` mỗi lần khởi động lại chain.
3. **Khóa ví yếu hơn khóa Web Crypto.** Web Crypto không hỗ trợ secp256k1, nên khóa ví phải nằm dạng byte trong bộ nhớ tab. Script XSS lọt vào là đọc được.

Bản tập trung giữ đúng **mục tiêu** của blockchain (lịch sử không sửa được mà không bị phát hiện, mỗi hành động chứng minh được ai làm), nhưng đạt bằng các cơ chế đơn giản hơn và kiểm được (mục 3).

## 2. Cái gì thay cái gì

| Bản blockchain | Bản tập trung | Giai đoạn |
| --- | --- | --- |
| Contract `TaskLedger.sol`: luật chuyển trạng thái T1–T7 | `shared/src/taskStateMachine.js` (một bảng dùng chung server và trình duyệt), `server/src/tasks/runTaskAction.js` | GĐ1, GĐ4 |
| Sự kiện `TaskEvent` trên chain | Bảng `task_events`, chỉ INSERT và SELECT | GĐ1 |
| Block chứa hash block trước | Mỗi dòng nhật ký có `prev_hash`, `entry_hash` (`shared/src/auditChain.js`) | GĐ5 |
| Ký giao dịch bằng ví secp256k1 | Ký hành động bằng khóa ECDSA P-256 của Web Crypto, khóa không xuất được (`shared/src/actionSignature.js`) | GĐ6 |
| Nhiều node cùng giữ sổ | Biên nhận do server ký (người dùng giữ) và mốc neo (Quản trị viên cất ngoài máy chủ) | GĐ7 |
| `PENDING_CHAIN`, `confirm-tx`, listener, reconcile, job dọn | Không còn: hành động đổi trạng thái ngay trong một transaction | GĐ1 |
| `chain-history` đọc từ node | `GET /tasks/:id/history` đọc `task_events` | GĐ1 |
| Liên kết ví, `wallet_nonces`, nạp gas | Không còn | GĐ1–GĐ3 |
| formHash, submissionHash băm địa chỉ ví và số nhiệm vụ trên chain (v1) | Băm id tài khoản và id nhiệm vụ (v2) | GĐ1 |
| Workspace `contracts/`, Hardhat, ethers | Đã xóa | GĐ2, GĐ3 |

## 3. Mô hình đe dọa: ai gian lận thì bị bắt ở đâu

| Kẻ gian | Làm gì | Bị phát hiện bởi |
| --- | --- | --- |
| Lỗi hay kẻ chiếm tài khoản ứng dụng MySQL | UPDATE, DELETE nhật ký | Không làm được: tài khoản chỉ có INSERT, SELECT |
| Người có root MySQL | Sửa một dòng (không tính lại hash) | Trigger chặn; nếu tắt trigger thì chuỗi hash đứt (`GET /admin/task-events/verify`), tab "Kiểm tra toàn vẹn" báo hash dòng lệch |
| Người có root MySQL | Sửa một dòng rồi tính lại hash cả chuỗi | Mốc neo cũ không khớp; biên nhận của người dùng báo "bị viết lại"; chữ ký người làm không còn khớp dữ liệu mới |
| Server bị chiếm | Tự ghi một hành động dưới tên người khác | Không có khóa ký của người đó: server từ chối khi ghi (400), và tab "Kiểm tra toàn vẹn" báo chữ ký sai |
| Kẻ nghe lén | Phát lại một request đã ký | Chữ ký quá 5 phút bị từ chối; cột `signature` UNIQUE nên gửi lại là 409 |
| Trình duyệt gian | Ký một nội dung, gửi bản mã khác | Server dựng lại câu được ký từ hash nó tự tính: 400, không ghi gì |

Chi tiết từng lớp: `server/src/tasks/README.md`, mục "Nhật ký".

## 4. Định dạng dữ liệu

Mọi câu được băm hay được ký đều là JSON chuẩn hóa (`canonicalJson`: khóa xếp theo thứ tự chữ cái, không khoảng trắng), dựng bằng **một hàm dùng chung** ở `shared/src/`. Server và trình duyệt gọi cùng hàm, nên không thể lệch nhau.

| Dữ liệu | Hàm | Ghi chú |
| --- | --- | --- |
| `entry_hash` của một dòng nhật ký | `computeTaskEventHash` | `v: 1` cho dòng chưa ký (trước GĐ6), `v: 2` có thêm `signature`, `signedAt` |
| Câu ký của hành động | `buildActionStatement` | `purpose: "taskledger.task-action"`. Hoàn thành và Hủy ký 32 byte 0 |
| Biên nhận | `buildEventReceiptStatement` | `purpose: "taskledger.event-receipt"`, có `keyId` của server |
| Mốc neo | `buildChainAnchorStatement` | `purpose: "taskledger.chain-anchor"` |

- **Chữ ký:** ECDSA P-256, SHA-256, dạng `r ‖ s` (64 byte, Base64), là dạng Web Crypto trả ra. Node kiểm với `dsaEncoding: 'ieee-p1363'`.
- **Khóa người dùng:** bọc chung bằng mật khẩu khóa, định dạng `"TLS1" ‖ độ dài ECDH (2 byte) ‖ PKCS8 ECDH ‖ PKCS8 ECDSA`. Xem `client/src/crypto/README.md`. Từ GĐ9 bản bọc chỉ nằm trong `localStorage` của thiết bị đã tạo khóa (khóa `taskledger.deviceKeys.<userId>`), cột `enc_private_key` đã bị xóa khỏi MySQL (`database/06_device_bound_keys.sql`).

## 5. Thay đổi API

| API | Thay đổi |
| --- | --- |
| `POST /tasks` và mọi `POST /tasks/:id/<hành động>` | Body bắt buộc có `signature: { value, signedAt }`. Phản hồi có thêm `receipt` |
| `GET /tasks/:id/history` | Có thêm `signature`, `signedAt`, `prevHash`, `entryHash`, `actorSigningPublicKey` |
| `PUT /me/keys` | Bắt buộc có `signingPublicKey` (khác khóa mã hóa). GĐ9: chỉ nhận hai khóa công khai, gửi kèm `encPrivateKey` bị 400 |
| `GET /me/keys` | GĐ9: chỉ trả `{ publicKey, signingPublicKey }`, không còn `encPrivateKey` |
| `POST /admin/users/:id/reset-keys` (mới, GĐ10) | Cấp lại khóa: cất khóa cũ vào `retired_user_keys`, bỏ khóa đang dùng, kết thúc mọi phiên. Chưa có khóa: 409 `KEYS_NOT_SET` |
| `GET /tasks/:id/history` | GĐ10: `actorSigningPublicKey` là khóa ký còn hiệu lực lúc ghi dòng đó, không phải khóa hiện tại |
| `GET /api/v1/server-key` (mới) | Khóa công khai của server, không cần đăng nhập |
| `GET /admin/task-events/verify` (mới) | Kiểm cả chuỗi hash |
| `GET /admin/task-events/anchor` (mới) | Xuất mốc neo |
| `POST /admin/task-events/anchor/verify` (mới) | Nạp mốc neo cũ để so |
| `POST /tasks/:id/confirm-tx`, `GET /tasks/:id/chain-history`, `/me/wallet...` | Đã xóa |
| `GET /api/v1/health` | Trả `{ ok, db, demoMode, time }`, không còn `chain` |

## 6. Khác với hồ sơ `.docx`

- **`01 Tai lieu phan tich thiet ke.docx`**: các phần nói về blockchain, contract, ví, gas, trạng thái `PENDING_CHAIN` không còn đúng. Luồng T1–T7 và quyền theo vai vẫn đúng, chỉ khác là trạng thái đổi ngay khi gọi API.
- **`03 Goi viec/M03 Smart contract TaskLedger.docx`, `M04 Tich hop blockchain phia server.docx`**: không còn dùng.
- **`M05 API nghiep vu nhiem vu.docx`**: R09 (`applyChainEvent` sau khi chain xác nhận) thay bằng `runTaskAction`; thêm chữ ký và biên nhận.
- **`M07 Giao dien web React.docx`**: bỏ ví và hộp thoại ký giao dịch; thêm tab "Kiểm tra toàn vẹn" và trang quản trị "Toàn vẹn nhật ký". Tiêu chí nghiệm thu 3 (không lưu gì vào bộ nhớ bền) có hai ngoại lệ: `client/src/tasks/receipts.js` cất biên nhận và khóa công khai server vào `localStorage`, vì không có gì bí mật và phải còn sau khi tải lại trang; `client/src/deviceKeys.js` (GĐ9) cất bản bọc khóa bí mật, vô dụng nếu không có mật khẩu khóa, còn khóa đã mở vẫn chỉ nằm trong bộ nhớ tab.
- **`docs/02 Ban mau giao dien/index.html`** và `client/public/prototype.html`: bản mẫu còn các màn hình ví và blockchain. Giữ nguyên làm tham chiếu bố cục.

## 7. Giới hạn đã biết

- **Khóa server nằm trên máy chủ.** Biên nhận và mốc neo chống được người chỉ nắm database. Ai chiếm được cả máy chạy server (đọc được `server/keys/`) thì ký được biên nhận mới. Chống được việc đó cần HSM hoặc bên thứ ba làm chứng (ví dụ công bố hash đầu chuỗi ra ngoài), ngoài phạm vi đồ án.
- **Server phát khóa công khai.** Server gian có thể đưa khóa ký giả của một người dùng. Cách chống: hai người so dấu vân tay khóa trực tiếp. Khóa server được trình duyệt "tin ở lần đầu" và báo nếu đổi.
- **Hoàn thành và Hủy** chỉ ký "đồng ý đóng", không ký chatDigest, vì chatDigest tính sau khi khóa phòng chat. chatDigest được bảo vệ bằng chuỗi hash và biên nhận.
- **Tài khoản tạo khóa trước GĐ6** không có khóa ký nên không thao tác được; Quản trị viên cấp lại khóa (GĐ10) là xử lý được. Database đã reset ở GĐ5 nên thực tế chưa có tài khoản nào như vậy.
- **Cấp lại khóa (GĐ10)** không khôi phục dữ liệu: nhiệm vụ bọc cho khóa cũ không đọc được nữa, chỉ nhiệm vụ giao sau đó dùng khóa mới. Lãnh đạo được cấp lại khóa thì cũng không đọc được nhiệm vụ mình đã giao; trong lúc Lãnh đạo chưa tạo khóa mới, Nhân viên chưa nộp bài được (bài nộp mã hóa tới khóa công khai của Lãnh đạo). Khóa công khai cũ cất trong `retired_user_keys` (chỉ thêm, trigger chặn cả root) để lịch sử trả đúng khóa ký còn hiệu lực lúc ghi từng dòng.
- **Khóa gắn với thiết bị (GĐ9).** Khóa chỉ dùng được trên đúng trình duyệt của đúng máy đã tạo. Xóa dữ liệu trình duyệt, cài lại máy, dùng trình duyệt khác đều là thiết bị mới và mất quyền đọc nhiệm vụ cũ. Đổi lại: máy lạ biết đủ mật khẩu cũng không đọc được gì, và database bị lộ không còn bản bọc nào để dò mật khẩu khóa. Script XSS chạy trên đúng máy đó vẫn đọc được bản bọc, nhưng phải đoán mật khẩu khóa (PBKDF2 310000 vòng).
- **Biên nhận trong `localStorage`** mất khi xóa dữ liệu trình duyệt, và script XSS xóa được (nhưng không bịa được). Vì vậy có nút tải biên nhận về.
- **Trình duyệt chỉ thấy các dòng của nhiệm vụ mình**, không thấy cả chuỗi. Kiểm cả chuỗi là việc của Quản trị viên.

## 8. Nghiệm thu

| # | Tiêu chí | Test |
| --- | --- | --- |
| 1 | Không còn blockchain trong luồng nhiệm vụ: không trạng thái `PENDING_CHAIN`, trình duyệt không có ví, build client không có `ethers`. (GĐ3 microservice: `contracts/` và `ethers` quay lại CHỈ ở phần ledger của server, xem mục 9) | `shared/test/constants.test.js`, build client không có `ethers` |
| 2 | Mỗi hành động đổi trạng thái và ghi đúng một dòng nhật ký trong cùng transaction | `server/test/tasks.test.js` (các test T1–T7) |
| 3 | Luật chuyển trạng thái giống nhau ở server và giao diện | `shared/test/taskStateMachine.test.js` |
| 4 | Tài khoản ứng dụng và cả root không sửa, xóa được nhật ký | `server/test/tasks.test.js` "Đầu chuỗi...", trigger kiểm bằng root (GĐ5) |
| 5 | Sửa, xóa, chèn, cắt đuôi nhật ký đều bị phép kiểm chuỗi bắt | `shared/test/auditChain.test.js` |
| 6 | Thiếu chữ ký, ký thay người khác, ký nội dung khác, chữ ký cũ, phát lại đều bị từ chối và không ghi gì | `server/test/tasks.test.js` "Chữ ký: ..." |
| 7 | Chữ ký Web Crypto của trình duyệt được server kiểm đúng | `server/test/cryptoFixture.test.js`, `client/test/crypto/keys.test.js` |
| 8 | Mọi hành động trả biên nhận có chữ ký server, khớp dòng nhật ký | `server/test/tasks.test.js` "Biên nhận: ..." |
| 9 | Viết lại lịch sử (kể cả tính lại cả chuỗi) bị biên nhận và mốc neo bắt | `client/test/tasks/integrityAudit.test.js`, `server/test/tasks.test.js` "Mốc neo: ..." |
| 10 | Khóa đã mở không nằm trong bộ nhớ bền của trình duyệt (từ GĐ9 chỉ bản bọc bằng mật khẩu khóa được cất, trong `deviceKeys.js`, có test chặn file đó chạm khóa đã mở) | `client/test/app/acceptance.test.js` |
| 11 | GĐ9: server không nhận, không trả, không còn cột giữ khóa bí mật; máy mới không có gì để mở, máy đã tạo khóa mở được, khóa cũ bị nhận ra | `server/test/keys.test.js` "A GĐ9: ...", `client/test/app/deviceKeys.test.js`, `client/test/app/acceptance.test.js` |
| 12 | GĐ10: cấp lại khóa thì tạo được khóa mới, hành động sau ký bằng khóa mới, dòng cũ vẫn kiểm đúng bằng khóa cũ; khóa cũ không sửa, xóa được | `server/test/tasks.test.js` "A GĐ10: ..."; trigger kiểm bằng root (GĐ10) |
| 13 | GĐ3 microservice: neo đầu chuỗi lên contract chỉ-thêm; chỉ Quản trị viên neo và kiểm; viết lại một dòng đã neo (kể cả tính lại cả chuỗi) bị "Kiểm với chain" bắt; mốc không tăng bị contract từ chối; chain tắt thì báo 503, nhiệm vụ không ảnh hưởng | `server/test/ledger.test.js`, `client/test/pages/adminIntegrityLedger.test.jsx` |

## 9. GĐ3 microservice: chain quay lại, chỉ làm nhân chứng cho mốc neo

Mục 1 bỏ blockchain vì chain giữ **luật nghiệp vụ**: mỗi hành động phải chờ giao dịch, trình duyệt phải có ví. GĐ3 không đưa những thứ đó quay lại. Chain chỉ thay **chỗ cất file mốc neo** (GĐ7):

| | File mốc neo (GĐ7) | Neo lên chain (GĐ3) |
| --- | --- | --- |
| Ai làm | Quản trị viên nhớ bấm, nhớ cất file ở máy khác | Server tự neo mỗi `LEDGER_ANCHOR_INTERVAL_MINUTES` phút (mặc định 10) nếu có dòng mới, kèm nút "Neo ngay" |
| Ai sửa được | Ai cầm file (nhưng chữ ký server lộ việc sửa) | Không ai: contract chỉ cho thêm, `lastEventId` tăng dần |
| Kiểm | Nạp từng file | "Kiểm với chain" so mọi mốc cùng lúc |
| Luồng nhiệm vụ | Không đổi | Không đổi: hành động vẫn xong ngay trong một transaction; chain tắt thì chỉ việc neo báo 503 |

- Contract `contracts/src/AnchorRegistry.sol`, biên dịch bằng `solc` bản npm, bản build được commit.
- Chain **Anvil** chạy trong `docker-compose.yml` (service `anvil`, `--state` lưu ra volume).
- Ví server là file `server/keys/ledger-wallet.key`, tự sinh như khóa ký biên nhận.
- Code ở `server/src/ledger/` (4 lớp). Phần này không có bảng MySQL nào và chỉ hỏi phần nhiệm vụ qua `task/index.js` (`ledgerHooks`).
- API mới: `GET /admin/ledger`, `POST /admin/ledger/anchor`, `GET /admin/ledger/verify`.
- Giới hạn: Anvil vẫn chạy trên chính máy chủ (mục 1, ý 1 vẫn đúng). Người chiếm cả máy xóa trắng được chain, nhưng việc đó lộ ra (contract đổi địa chỉ, mất hết mốc) và họ không bịa được mốc cũ khớp với lịch sử đã sửa. Trỏ `LEDGER_RPC_URL` sang một chain do bên khác giữ là đủ để chống cả việc đó, code không đổi.

## 10. Bản sao phi tập trung (A GĐ1–GĐ4 bản sao): dữ liệu nằm cả ở nơi máy chủ không với tới

Mục 3 và mục 9 chỉ **phát hiện** việc sửa lịch sử. Người nắm cả máy chủ xóa trắng MySQL và Anvil (cùng
máy) thì không còn gì để khôi phục. Đề bài đòi **phi tập trung**: không một bên nào được nắm mọi bản sao.

| | Trước | A GĐ1 bản sao |
| --- | --- | --- |
| Bản sao dữ liệu | Chỉ có MySQL trên VPS | Gói nhật ký trên IPFS, ghim ở node follower của **bên khác** |
| Ai xóa được | Người nắm VPS | Không ai từ xa: follower chỉ ghim thêm, không có lệnh gỡ |
| Viết lại lịch sử rồi gửi lại | | Follower từ chối (`FORK`), giữ bản cũ làm bằng chứng |
| Luồng nhiệm vụ | | Không đổi: IPFS tắt thì chỉ việc đóng gói báo 503 |

- Gói (`shared/src/replicaBundle.js`): đoạn nhật ký mới, ảnh chụp các nhiệm vụ liên quan (bản mã), móc
  vào gói trước bằng `prevCid` và `prevEntryHash`, ký bằng khóa ký biên nhận của server. Không có chat:
  chat bị xóa khi nhiệm vụ kết thúc theo thiết kế.
- Server tự kiểm gói bằng đúng hàm của follower trước khi đưa lên, và dừng nếu nhật ký đã gửi bị viết
  lại (`REPLICA_FORK`) hay chuỗi hash trong database đứt (`REPLICA_LOG_BROKEN`).
- Mạng IPFS **riêng** (swarm key, không bootstrap công khai, định tuyến chỉ qua DHT riêng): bản mã và
  siêu dữ liệu không ra mạng công khai.
- Code: `server/src/task/{domain/replicaRules.js, application/replicaService.js, infra/ipfs/,
  infra/mysql/replicaRepository.js, present/http/replicaRoutes.js, present/jobs/replicaJob.js}`,
  `database/09_replica.sql`, `scripts/replica-follow.mjs`, `deploy/ipfs/`, `deploy/replica-follower/`.
- API: `GET /admin/replica`, `POST /admin/replica/publish` (ADMIN), `GET /replica/head` (khóa follower).
- A GĐ2 bản sao (gói v2): thêm phần CÔNG KHAI của tài khoản có mặt trong đoạn (identity trả qua
  `findReplicaProfiles`, không bao giờ có mật khẩu hay bí mật 2FA) và CID của từng file đính kèm bản mã.
  Follower kiểm thêm chữ ký người làm trên từng hành động, ghi nhớ khóa ký của từng người (khóa bị đổi
  ngoài quy trình cấp lại khóa thì báo `USER_KEY_SWAPPED`), và SHA-256 của từng file.
- A GĐ3 bản sao: `server/scripts/replica-restore.js` dựng lại database từ các gói (kiểm hết trước khi
  ghi bằng `verifyReplicaSequence`, gộp bằng `mergeReplicaBundles` trong `shared/src/replicaRestore.js`;
  chỉ ghi vào database trống; câu SQL với danh sách cột cố định). Đã diễn tập trên MySQL mới tinh: nhật
  ký khớp từng dòng với bản gốc. Quy trình: docs/07 mục 12.
- A GĐ4 bản sao: trang Quản trị viên `/quan-tri/ban-sao` (`client/src/pages/AdminReplicaPage.jsx`): số
  node đang nối (0 thì cảnh báo: bản sao chỉ nằm trên chính máy chủ), số gói, **số dòng chưa có bản sao**
  (phần sẽ mất nếu máy chủ bị xóa ngay lúc này), nút "Đóng gói ngay", bảng gói gần nhất với CID để đối
  chiếu với follower, file mất hay bị sửa, lý do dừng đóng gói.

### 10.1. Hỏi đáp khi vấn đáp

**"Phi tập trung" nằm ở đâu, khi đã có blockchain?** Chain Anvil chạy trên cùng VPS: nó chỉ chứng minh
lịch sử bị sửa, không giữ dữ liệu, và người nắm VPS xóa được cả hai. Bản sao IPFS nằm ở máy của **bên
khác** (follower). Server không có quyền gì trên máy đó: không ra lệnh gỡ ghim được, không sửa được gói đã
ghim. Muốn xóa mọi bản sao phải chiếm được cả server lẫn mọi follower.

**Vì sao IPFS, không đưa dữ liệu lên blockchain?** Blockchain lưu dữ liệu thì đắt và mọi node đều đọc
được. IPFS lưu theo nội dung: CID là hash của nội dung, nên node nào gửi gói cũng không sửa được mà không
đổi CID. Chain vẫn giữ vai nhân chứng (mục 9), IPFS giữ dữ liệu.

**Vì sao không dùng IPFS Cluster?** Pinset của Cluster đồng bộ hai chiều: server gỡ ghim là mọi node
cũng gỡ. Follower của mình **chỉ ghim thêm**, không có code gỡ ghim.

**Kẻ chiếm server sửa lịch sử rồi đóng gói lại thì sao?** Gói mới phải nối vào gói follower đang giữ
(`prevCid`, `prevEntryHash`). Viết lại dòng cũ thì không nối được: follower báo `FORK`, ngừng nhận, giữ bản
cũ làm bằng chứng. Xóa database rồi làm lại từ đầu thì follower báo `SERVER_LOST_LOG`, `SERVER_ROLLED_BACK`.

**Kẻ chiếm server tự ghi hành động giả của một nhân viên?** Không có khóa bí mật của nhân viên (nằm trên
thiết bị của họ) thì không ký được: follower báo `BAD_USER_SIGNATURE`. Khai một khóa giả cho nhân viên đó
rồi ký bằng khóa giả: follower đã ghi nhớ khóa thật, báo `USER_KEY_SWAPPED` (trừ khi khóa cũ nằm trong
danh sách khóa đã thôi dùng, tức cấp lại khóa đúng quy trình).

**Bản sao có làm lộ dữ liệu mật không?** Nội dung nhiệm vụ và file ở dạng **bản mã** (mã hóa đầu cuối
trên trình duyệt), follower không đọc được. Không có chat, mật khẩu, bí mật 2FA. Mạng IPFS riêng (swarm
key, không bootstrap công khai) nên không ai ngoài các node có khóa mạng tải được gói. Follower thấy
được siêu dữ liệu: ai làm gì lúc nào, cấp mật, hạn chót.

**Follower bị chiếm thì sao?** Nó chỉ có bản mã, không có khóa để giải. Nó xóa được bản của chính nó,
không đụng được server hay follower khác: nên có từ hai follower ở hai bên khác nhau. Khi khôi phục, công
cụ kiểm lại mọi gói bằng chữ ký server nên follower không chèn được gói giả.

**Mất tối đa bao nhiêu dữ liệu?** Các dòng sau gói cuối: tối đa `REPLICA_INTERVAL_MINUTES` phút (mặc định
10). Trang Bản sao hiện đúng số dòng đó. Kẻ chiếm server tắt việc đóng gói thì phần **sau** lúc bị chiếm
không có bản sao, nhưng mọi thứ **trước** đó vẫn an toàn ở follower.

**Khôi phục thế nào, đã thử chưa?** `npm run replica:restore` (docs/07 mục 12): kiểm hết gói, chỉ ghi vào
database trống, rồi kiểm lại chuỗi. Đã diễn tập trên MySQL mới tinh: 2.340 dòng nhật ký khớp checksum với
bản gốc. Người dùng phải được cấp mật khẩu tạm và thiết lập lại 2FA (bản sao cố ý không có hai thứ đó).

**Vì sao follower không báo kết quả kiểm về server?** Kẻ chiếm server sẽ tắt hay giả tín hiệu đó. Cảnh báo
nằm ở máy follower, người giữ follower tự xem.

**Giới hạn đã biết:**

- Lần chạy đầu, follower tin khóa server nó thấy (như SSH): server đã bị chiếm từ trước lần đó thì không
  phát hiện được. Nên so mã khóa với `GET /api/v1/server-key` bằng một kênh khác khi dựng follower.
- Follower không tự báo khi server **ngừng** đưa gói mới (chỉ thấy "không có gì mới").
- Mất khóa ký server (`server/keys/`) thì sau khi khôi phục, follower phải xác nhận khóa mới bằng tay.
