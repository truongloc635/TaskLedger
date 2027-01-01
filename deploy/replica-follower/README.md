# Follower bản sao IPFS

Thiết kế: `docs/diagrams/TaskLedger-next-ai.drawio` (trang C4-2 Container, SD-08 Bản sao, SD-09 Khôi phục).

Follower là **node của bên khác** giữ bản sao nhật ký nhiệm vụ của TaskLedger. Nó chạy trên một máy
**không phải VPS** (máy của bạn, của một thành viên khác trong nhóm, của một đơn vị khác), gồm hai phần:

- một node IPFS (kubo) riêng: `docker-compose.yml` trong thư mục này;
- script `scripts/replica-follow.mjs`: hỏi server gói mới nhất, kéo gói về qua mạng IPFS riêng, **tự
  kiểm**, rồi ghim lại.

```
VPS (server)                                     Máy follower
task-service ── đóng gói 10 phút/lần ──► kubo ◄─ swarm 4001 (mạng riêng) ─► kubo ◄── replica-follow.mjs
             └─ GET /api/v1/replica/head ◄──────────── HTTPS ───────────────────────────┘
```

## Vì sao như vậy

Các lớp GĐ5–GĐ7 và chain chỉ **phát hiện** được việc sửa lịch sử. Người nắm cả máy chủ xóa trắng
database (cùng chain chạy trên chính máy đó) thì dữ liệu **mất hẳn**. Follower giữ một bản sao ở chỗ
người đó không với tới:

| Câu hỏi                                                    | Trả lời                                                                                                                      |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Gói có bị tráo giữa đường không?                           | Không: IPFS đặt tên gói bằng CID = hash nội dung, node tự kiểm nội dung khớp CID                                             |
| Server bị chiếm có xóa được bản sao không?                 | Không: follower **không bao giờ gỡ ghim**, server không ra lệnh được cho nó                                                  |
| Server bị chiếm có viết lại lịch sử rồi gửi bản mới không? | Gửi được, nhưng follower **từ chối**: gói mới không nối vào gói đang giữ (`FORK`)                                            |
| Server bị chiếm có tự bịa hành động không?                 | Không qua được: follower kiểm **chữ ký người làm** trên từng dòng (GĐ2)                                                      |
| Server khai khóa ký giả cho một người rồi ký thay?         | Bị bắt: follower **ghi nhớ khóa ký** của từng người, khóa đổi phải có trong danh sách khóa đã thôi dùng (`USER_KEY_SWAPPED`) |
| Bản sao có mật khẩu, bí mật 2FA không?                     | Không: chỉ phần công khai (tên, vai trò, cấp mật, khóa công khai)                                                            |
| Follower đọc được nhiệm vụ không?                          | Không: nội dung là **bản mã** mã hóa đầu cuối từ trình duyệt; không có chat                                                  |
| Vì sao không dùng IPFS Cluster?                            | Pinset của Cluster đồng bộ **hai chiều**: gỡ ghim ở VPS là lan sang mọi node                                                 |
| Vì sao mạng IPFS riêng?                                    | Mạng công khai thì ai biết CID cũng tải được, và không thu hồi được                                                          |

Một gói (v2) gồm: các dòng nhật ký, ảnh chụp nhiệm vụ liên quan (bản mã), phần công khai của những
người có mặt (`users`, `retiredKeys`) và CID của từng file đính kèm (`files`, mỗi file bản mã một CID
riêng trên IPFS). Follower kiểm mỗi gói sáu thứ (code ở `shared/src/replicaBundle.js`, có test):

1. `verifyReplicaBundle`: các dòng nhật ký móc liền nhau, `entry_hash` tính lại khớp nội dung, hash nội
   dung khớp, danh sách file khớp các file đính kèm của nhiệm vụ;
2. `isReplicaSignedBy`: chữ ký server đúng, bằng khóa đã ghi nhớ ở lần chạy đầu (tin lần đầu, như SSH);
3. `verifyReplicaContinuation`: gói nối tiếp đúng gói đang giữ (số thứ tự, `prevCid`, `prevEntryHash`);
4. `verifyReplicaUserSignatures`: chữ ký người làm trên từng dòng (GĐ6), bằng khóa còn hiệu lực lúc ghi
   dòng đó. Dòng chưa ký (trước GĐ6) hay tài khoản đã xóa thì chỉ đếm là "không kiểm được";
5. `checkReplicaUserKeys`: khóa ký của từng người nối tiếp giữa các gói;
6. từng file: ghim, đọc lại, SHA-256 khớp SHA-256 server ghi lúc nhận file.

Sai một thứ thì follower **ngừng nhận gói mới**, ghi cảnh báo vào file trạng thái, và giữ nguyên các
gói cũ làm bằng chứng.

## Cài đặt (làm một lần trên máy follower)

Cần Docker và Node 24, và một bản clone của repo này (script dùng `@taskledger/shared`).

```bash
npm install
cp deploy/replica-follower/.env.example deploy/replica-follower/.env
```

Mở `deploy/replica-follower/.env`, điền:

- `REPLICA_SERVER_URL`, ví dụ `https://taskledger.tech`;
- `REPLICA_FOLLOWER_TOKEN` và `IPFS_SWARM_KEY`: chép **đúng** hai giá trị này từ `.env` trên VPS (xem
  bằng `grep -E '^(REPLICA_FOLLOWER_TOKEN|IPFS_SWARM_KEY)=' ~/taskledger/.env`). Đây là bí mật: chỉ chép
  qua kênh an toàn (SSH), không dán vào chat.

Rồi bật node và chạy follower:

```bash
npm run replica:follower:up          # bật node kubo của follower (cổng API 127.0.0.1:5101)
npm run replica:follow -- --once     # chạy thử một lượt
npm run replica:follow               # chạy mãi, mỗi 5 phút một lượt (Ctrl+C để dừng)
```

Lượt đầu in ra `Ghi nhớ khóa server lần đầu: 0x...`. Nên so mã này với mã khóa trên trang của server
(hoặc `curl https://taskledger.tech/api/v1/server-key`) để chắc là đang theo dõi đúng server.

Trạng thái nằm ở `deploy/replica-follower/state/replica-state.json` (khóa server đã ghi nhớ, phần đầu
các gói đã ghim, cảnh báo nếu có). Các gói nằm trong volume docker `follower-ipfs-data`: **đừng xóa
volume này**.

## Chạy thử trên cùng một máy với server dev

```bash
docker compose --env-file .env up -d ipfs                 # node của "server"
npm run dev                                               # server, đóng gói mỗi 10 phút
```

`deploy/replica-follower/.env`: `REPLICA_SERVER_URL=https://localhost:8443`,
`REPLICA_PEER_HOST=host.docker.internal`, hai khóa chép từ `.env` gốc. Node không tin chứng chỉ mkcert
nên chạy follower kèm CA của mkcert:

```bash
NODE_EXTRA_CA_CERTS="$(mkcert -CAROOT)/rootCA.pem" npm run replica:follow -- --once
```

Diễn tập mất máy chủ: `docker stop taskledger-ipfs`, rồi đọc gói ngay trên node follower:
`docker exec taskledger-follower-ipfs ipfs cat --offline <cid>`.

## Nhiều follower trên một máy

Mỗi follower theo một server (swarm key khác nhau) cần node kubo, cổng API và file trạng thái riêng.
Tạo thêm một file cấu hình, ví dụ `.env.vps` (tên `.env.*` đã nằm trong `.gitignore`):

```bash
FOLLOWER_PROJECT=taskledger-follower-vps      # tên project docker, container, volume riêng
FOLLOWER_IPFS_API_PORT=5102
REPLICA_IPFS_API_URL=http://127.0.0.1:5102
REPLICA_STATE_FILE=deploy/replica-follower/state/vps-state.json
# ...các biến còn lại như .env.example
```

```bash
docker compose -f deploy/replica-follower/docker-compose.yml --env-file deploy/replica-follower/.env.vps up -d --wait
node scripts/replica-follow.mjs --env deploy/replica-follower/.env.vps          # thêm --once để chạy một lượt
```

Không có `FOLLOWER_PROJECT` thì dùng tên cũ (`taskledger-follower`), nên follower đang chạy không đổi gì.

## Khi có cảnh báo

| Cảnh báo                                             | Nghĩa là                                                                    |
| ---------------------------------------------------- | --------------------------------------------------------------------------- |
| `FORK`                                               | Server gửi gói không nối vào gói đang giữ: lịch sử đã gửi đi bị viết lại    |
| `BAD_SIGNATURE`                                      | Gói không ký bằng khóa server đã ghi nhớ: server bị thay khóa, hoặc gói giả |
| `EVENT_TAMPERED`, `CHAIN_BROKEN`, `CONTENT_TAMPERED` | Nội dung gói không khớp hash của chính nó                                   |
| `SERVER_ROLLED_BACK`, `SERVER_LOST_LOG`              | Sổ gói trên server bị lùi lại hoặc mất: database bị xóa hay thay            |
| `BAD_USER_SIGNATURE`                                 | Có hành động không mang chữ ký đúng của người làm: ai đó ghi thay họ        |
| `USER_KEY_SWAPPED`                                   | Khóa ký của một người bị đổi mà không qua cấp lại khóa hợp lệ               |
| `FILE_MISMATCH`                                      | File kéo về không khớp SHA-256 ghi trong gói                                |

Điều tra xong (ví dụ server được dựng lại hợp lệ với khóa mới), xóa mục `"alert"` trong file trạng thái
để follower chạy tiếp. Đổi khóa server thì xóa cả `"serverKey"` để follower ghi nhớ khóa mới.

## Giới hạn

- Follower chỉ đồng bộ **lúc máy bật**. Server mất lúc máy follower đang tắt thì mất phần chưa kịp
  đồng bộ; phần cũ vẫn còn. Thêm follower thứ hai (máy khác) để giảm rủi ro.
- Dựng lại database từ các gói: `npm run replica:restore` (trang SD-09 của sơ đồ). Server báo file `MISSING` (mất trên đĩa) hay
  `HASH_MISMATCH` (bị sửa trên đĩa) thì file đó không có bản sao: follower chỉ ghi nhận.
- Không sao lưu mật khẩu, bí mật 2FA (cố ý): khôi phục xong, Quản trị viên cấp mật khẩu tạm mới, người
  dùng thiết lập lại 2FA. Khóa bí mật vẫn nằm trên thiết bị của từng người nên vẫn mở được nhiệm vụ.
- Đóng gói đọc lại mọi file của nhiệm vụ có hoạt động mới (IPFS tự bỏ trùng, nhưng vẫn tốn đọc đĩa).
- Dữ liệu đã ghim ở follower **không thu hồi được** từ xa. Đó là cái giá của việc "không ai xóa được".
