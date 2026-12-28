# Bản sao phi tập trung trên IPFS

Tài liệu thiết kế phần **bản sao**: nhật ký nhiệm vụ được đóng gói lên một mạng IPFS riêng, node
**follower** của bên khác kéo về, kiểm rồi giữ. Máy chủ bị xóa trắng thì dựng lại được từ các gói đó.

| Muốn biết | Đọc |
| --- | --- |
| Vì sao làm, thiết kế, hỏi đáp vấn đáp | Tài liệu này |
| Sơ đồ tuần tự đóng gói, follower, khôi phục | `docs/08 So do kien truc.md` mục 5.9 |
| Cài và chạy follower, cảnh báo của follower | `deploy/replica-follower/README.md` |
| Bật trên VPS, dựng lại máy chủ từ bản sao | `docs/07 Deploy VPS.md` mục 11, 12 |

## 1. Bài toán

Các lớp bảo vệ trước đó (`docs/05` mục 3, 9) chỉ **phát hiện** việc sửa lịch sử: chuỗi hash, chữ ký
người làm, biên nhận, mốc neo trên chain. Người nắm cả máy chủ xóa trắng MySQL và Anvil (cùng máy) thì
không còn gì để khôi phục. Đề bài lại đòi **phi tập trung**: không một bên nào được nắm mọi bản sao.

| | Trước | Có bản sao |
| --- | --- | --- |
| Bản sao dữ liệu | Chỉ có MySQL trên VPS | Gói nhật ký trên IPFS, ghim ở node follower của **bên khác** |
| Ai xóa được | Người nắm VPS | Không ai từ xa: follower chỉ ghim thêm, không có lệnh gỡ |
| Viết lại lịch sử rồi gửi lại | Chỉ bị phát hiện | Follower từ chối (`FORK`), giữ bản cũ làm bằng chứng |
| Server giả hành động của người dùng | Bị chữ ký người làm bắt | Follower cũng bắt, kể cả khi server khai khóa giả |
| Luồng nhiệm vụ | | Không đổi: IPFS tắt thì chỉ việc đóng gói báo 503 |

## 2. Thiết kế

```
 task-service ──(mỗi 10 phút)──► IPFS node trên VPS ◄══ libp2p, cổng 4001, swarm key ══► IPFS follower
   đóng gói, ký,                   (mạng riêng)                                        (máy bên khác)
   tự kiểm, ghi sổ gói                                                                       ▲
        ▲                                                                                    │ ghim
        └──────────── GET /api/v1/replica/head (Bearer khóa follower) ─── replica-follow.mjs ┘ kiểm
```

- **Mạng IPFS riêng**: swarm key, bỏ bootstrap công khai, định tuyến chỉ qua DHT riêng, tắt MDNS,
  AutoTLS, WebSocket (`deploy/ipfs/001-private-network.sh`). Node không có swarm key bị ngắt ngay khi bắt
  tay, nên bản mã và siêu dữ liệu không ra mạng công khai.
- **Không dùng IPFS Cluster**: pinset của Cluster đồng bộ hai chiều, server gỡ ghim là mọi node cũng gỡ.
  Follower tự viết (`scripts/replica-follow.mjs`) **chỉ ghim thêm**, không có code gỡ ghim.
- **Follower không báo về server**: kẻ chiếm server sẽ tắt hay giả tín hiệu đó. Cảnh báo nằm ở máy follower.

## 3. Gói

Code: `shared/src/replicaBundle.js` (dùng chung server, follower, công cụ khôi phục; có test).

| Phần | Nội dung |
| --- | --- |
| Đầu gói | `seq`, `prevCid`, `fromEventId`, `lastEventId`, `eventCount`, `prevEntryHash`, `lastEntryHash`, `contentHash`, `createdAt`, `keyId`, `signature` (khóa ký biên nhận của server) |
| `events` | Đoạn nhật ký mới, tối đa 500 dòng, đúng như trong `task_events` (hash, chữ ký người làm) |
| `tasks` | Ảnh chụp các nhiệm vụ có dòng trong đoạn: nhiệm vụ, thành viên, phản hồi, bài nộp, file, ở dạng **bản mã** |
| `users`, `retiredKeys` | Phần **công khai** của tài khoản có mặt: tên, vai trò, cấp mật, trạng thái, khóa công khai, khóa đã thôi dùng (identity trả qua `findReplicaProfiles`) |
| `files` | Mỗi file đính kèm: `attachmentId`, `sha256`, `status` (`OK`, `MISSING`, `HASH_MISMATCH`), `cid` riêng |

**Không có**: chat (bị xóa khi nhiệm vụ kết thúc, theo thiết kế), mật khẩu, bí mật 2FA, nhật ký truy cập.

Gói là JSON chuẩn hóa. Gói móc vào gói trước bằng `prevCid` và `prevEntryHash`, như nhật ký móc dòng trước.
Gói v1 (GĐ1, chưa có `users`, `retiredKeys`, `files`) vẫn đọc được.

## 4. Server đóng gói

`server/src/task/application/replicaService.js`, hẹn giờ ở `present/jobs/replicaJob.js`:

1. Đọc gói cuối trong sổ `replica_bundles` (chỉ thêm: trigger chặn sửa, xóa; `database/09_replica.sql`).
2. Đọc tối đa 500 dòng sau đó cùng ảnh chụp nhiệm vụ, trong một snapshot nhất quán.
3. `planReplicaBundle` (`domain/replicaRules.js`): dòng đầu không nối gói cũ nghĩa là nhật ký đã gửi bị
   viết lại, dừng với `REPLICA_FORK`.
4. Đưa từng file bản mã lên IPFS. File mất trên đĩa (`MISSING`) hay bị sửa trên đĩa (`HASH_MISMATCH`)
   thì không đưa, ghi vào gói và báo Quản trị viên.
5. Dựng gói, ký, **tự kiểm bằng đúng hàm của follower**. Chuỗi hash trong database đứt thì dừng với
   `REPLICA_LOG_BROKEN`, không bao giờ đưa lên một gói hỏng.
6. Đưa gói lên IPFS, ghi sổ. Còn dòng mới thì lặp lại (tối đa 20 gói một lượt).

## 5. Follower kiểm

Mỗi gói, theo thứ tự; sai một thứ là ngừng nhận và giữ bản cũ làm bằng chứng:

1. Chuỗi hash trong gói liền, `entry_hash` tính lại khớp, hash nội dung khớp, danh sách file khớp.
2. Chữ ký server, bằng khóa ghi nhớ ở lần chạy đầu (tin lần đầu, như SSH).
3. Nối đúng gói đang giữ (`seq`, `prevCid`, `prevEntryHash`).
4. Chữ ký người làm trên từng dòng, bằng khóa còn hiệu lực lúc ghi dòng đó.
5. Khóa ký của từng người nối tiếp giữa các gói: đổi khóa mà khóa cũ không nằm trong `retiredKeys`
   (không phải cấp lại khóa đúng quy trình) là `USER_KEY_SWAPPED`.
6. Ghim từng file, đọc lại, SHA-256 khớp.

Bảng cảnh báo và cách xử lý: `deploy/replica-follower/README.md`.

## 6. Khôi phục

`npm run replica:restore` (`server/scripts/replica-restore.js`, phần thuần ở `shared/src/replicaRestore.js`):
kiểm **hết** các gói trước khi ghi (`verifyReplicaSequence`), chỉ ghi vào database trống, câu SQL với
danh sách cột cố định, ghi nhật ký và sổ gói trong một transaction rồi kiểm lại cả chuỗi. Tài khoản nhận
mật khẩu ngẫu nhiên không ai biết; Quản trị viên ở `--admin` dùng `SEED_ADMIN_PASSWORD`, rồi cấp mật khẩu
tạm cho người khác. Quy trình: `docs/07` mục 12.

Đã diễn tập hai lần, mỗi lần trên một MySQL mới tinh:

| Ngày | Nguồn | Kết quả |
| --- | --- | --- |
| 28/12/2026 | 6 gói của bản dev | 2.340 dòng nhật ký khớp checksum với database gốc |
| 28/12/2026 | 1 gói thật của VPS | Nhật ký (52 dòng), nhiệm vụ (30), 11 file khớp checksum với VPS |

## 7. Giao diện

Trang Quản trị viên `/quan-tri/ban-sao` (`client/src/pages/AdminReplicaPage.jsx`): số node đang nối (0
thì cảnh báo: bản sao chỉ nằm trên chính máy chủ), số gói, **số dòng chưa có bản sao** (phần sẽ mất nếu
máy chủ bị xóa ngay lúc này), nút "Đóng gói ngay", bảng gói gần nhất với CID để đối chiếu với follower,
file mất hay bị sửa, lý do dừng đóng gói. Trang chỉ có số dòng, hash, CID, không có nội dung nhiệm vụ.

## 8. Code và API

| Phần | Ở đâu |
| --- | --- |
| Gói, kiểm gói, khôi phục | `shared/src/replicaBundle.js`, `shared/src/replicaRestore.js` |
| Server | `server/src/task/{domain/replicaRules.js, application/replicaService.js, infra/ipfs/, infra/mysql/replicaRepository.js, present/http/replicaRoutes.js, present/jobs/replicaJob.js}` |
| Phần công khai của tài khoản | `identity`: `findReplicaProfiles`, `POST /internal/directory/replica-profiles` |
| Bảng | `database/09_replica.sql` |
| Follower, khôi phục | `scripts/replica-follow.mjs`, `server/scripts/replica-restore.js`, `deploy/replica-follower/` |
| Node IPFS | service `ipfs` trong `docker-compose.yml`, `deploy/ipfs/001-private-network.sh` |
| API | `GET /admin/replica`, `POST /admin/replica/publish` (ADMIN); `GET /replica/head` (khóa follower) |
| Biến môi trường | `IPFS_SWARM_KEY`, `REPLICA_FOLLOWER_TOKEN`, `REPLICA_IPFS_API_URL`, `REPLICA_INTERVAL_MINUTES`, `IPFS_SWARM_BIND` |

Các giai đoạn: GĐ1 gói nhật ký và follower (`92871a7`), GĐ2 tài khoản công khai và file (`a1a32f9`), GĐ3
công cụ khôi phục (`1ee291b`), GĐ4 giao diện (`d966ec9`), nhiều follower trên một máy (`58a4675`).

## 9. Hỏi đáp khi vấn đáp

**"Phi tập trung" nằm ở đâu, khi đã có blockchain?** Chain Anvil chạy trên cùng VPS: nó chỉ chứng minh
lịch sử bị sửa, không giữ dữ liệu, và người nắm VPS xóa được cả hai. Bản sao IPFS nằm ở máy của **bên
khác** (follower). Server không có quyền gì trên máy đó: không ra lệnh gỡ ghim được, không sửa được gói đã
ghim. Muốn xóa mọi bản sao phải chiếm được cả server lẫn mọi follower.

**Vì sao IPFS, không đưa dữ liệu lên blockchain?** Blockchain lưu dữ liệu thì đắt và mọi node đều đọc
được. IPFS lưu theo nội dung: CID là hash của nội dung, nên node nào gửi gói cũng không sửa được mà không
đổi CID. Chain vẫn giữ vai nhân chứng (`docs/05` mục 9), IPFS giữ dữ liệu.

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

**Khôi phục thế nào, đã thử chưa?** Mục 6: kiểm hết gói, chỉ ghi vào database trống, rồi kiểm lại chuỗi.
Đã diễn tập cả với dữ liệu thật của VPS: khớp checksum từng bảng. Người dùng phải được cấp mật khẩu tạm và
thiết lập lại 2FA (bản sao cố ý không có hai thứ đó).

**Vì sao follower không báo kết quả kiểm về server?** Kẻ chiếm server sẽ tắt hay giả tín hiệu đó. Cảnh báo
nằm ở máy follower, người giữ follower tự xem.

## 10. Giới hạn đã biết

- Lần chạy đầu, follower tin khóa server nó thấy (như SSH): server đã bị chiếm từ trước lần đó thì không
  phát hiện được. Nên so mã khóa với `GET /api/v1/server-key` bằng một kênh khác khi dựng follower.
- Follower không tự báo khi server **ngừng** đưa gói mới (chỉ thấy "không có gì mới").
- Mất khóa ký server (`server/keys/`) thì sau khi khôi phục, follower phải xác nhận khóa mới bằng tay.
- Đóng gói đọc lại mọi file của nhiệm vụ có hoạt động mới (IPFS tự bỏ trùng, nhưng vẫn tốn đọc đĩa).
- File `MISSING`, `HASH_MISMATCH` trên server thì không có bản sao: follower chỉ ghi nhận.
- Follower trên máy cá nhân chỉ chạy khi máy bật; bản demo hiện có một follower (nên có từ hai, ở hai bên).
