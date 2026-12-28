# Follower bản sao IPFS (A GĐ1 bản sao)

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

| Câu hỏi                                                    | Trả lời                                                                           |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Gói có bị tráo giữa đường không?                           | Không: IPFS đặt tên gói bằng CID = hash nội dung, node tự kiểm nội dung khớp CID  |
| Server bị chiếm có xóa được bản sao không?                 | Không: follower **không bao giờ gỡ ghim**, server không ra lệnh được cho nó       |
| Server bị chiếm có viết lại lịch sử rồi gửi bản mới không? | Gửi được, nhưng follower **từ chối**: gói mới không nối vào gói đang giữ (`FORK`) |
| Server bị chiếm có tự bịa gói không?                       | Bịa được nhưng không có khóa của người dùng: chữ ký từng hành động (GĐ6) vẫn lộ   |
| Follower đọc được nhiệm vụ không?                          | Không: nội dung là **bản mã** mã hóa đầu cuối từ trình duyệt; không có chat       |
| Vì sao không dùng IPFS Cluster?                            | Pinset của Cluster đồng bộ **hai chiều**: gỡ ghim ở VPS là lan sang mọi node      |
| Vì sao mạng IPFS riêng?                                    | Mạng công khai thì ai biết CID cũng tải được, và không thu hồi được               |

Follower kiểm mỗi gói ba thứ (code ở `shared/src/replicaBundle.js`, có test):

1. `verifyReplicaBundle`: các dòng nhật ký móc liền nhau, `entry_hash` tính lại khớp nội dung, hash nội
   dung khớp;
2. `isReplicaSignedBy`: chữ ký server đúng, bằng khóa đã ghi nhớ ở lần chạy đầu (tin lần đầu, như SSH);
3. `verifyReplicaContinuation`: gói nối tiếp đúng gói đang giữ (số thứ tự, `prevCid`, `prevEntryHash`).

Sai một trong ba thì follower **ngừng nhận gói mới**, ghi cảnh báo vào file trạng thái, và giữ nguyên các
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

## Khi có cảnh báo

| Cảnh báo                                             | Nghĩa là                                                                    |
| ---------------------------------------------------- | --------------------------------------------------------------------------- |
| `FORK`                                               | Server gửi gói không nối vào gói đang giữ: lịch sử đã gửi đi bị viết lại    |
| `BAD_SIGNATURE`                                      | Gói không ký bằng khóa server đã ghi nhớ: server bị thay khóa, hoặc gói giả |
| `EVENT_TAMPERED`, `CHAIN_BROKEN`, `CONTENT_TAMPERED` | Nội dung gói không khớp hash của chính nó                                   |
| `SERVER_ROLLED_BACK`, `SERVER_LOST_LOG`              | Sổ gói trên server bị lùi lại hoặc mất: database bị xóa hay thay            |

Điều tra xong (ví dụ server được dựng lại hợp lệ với khóa mới), xóa mục `"alert"` trong file trạng thái
để follower chạy tiếp. Đổi khóa server thì xóa cả `"serverKey"` để follower ghi nhớ khóa mới.

## Giới hạn

- Follower chỉ đồng bộ **lúc máy bật**. Server mất lúc máy follower đang tắt thì mất phần chưa kịp
  đồng bộ; phần cũ vẫn còn. Thêm follower thứ hai (máy khác) để giảm rủi ro.
- GĐ1 chưa có file đính kèm (bản mã trong `server/uploads/`) và dữ liệu identity (khóa công khai người
  dùng): GĐ2. Công cụ dựng lại database từ các gói: GĐ3.
- Dữ liệu đã ghim ở follower **không thu hồi được** từ xa. Đó là cái giá của việc "không ai xóa được".
