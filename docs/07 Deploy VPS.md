# 07. Deploy TaskLedger lên VPS

Tài liệu này hướng dẫn đưa bản microservice (docs/06) lên một VPS Linux để người khác truy cập qua
Internet bằng HTTPS thật. Mọi lệnh đều chạy được lại từ đầu trên một máy mới.

## 1. Sơ đồ khi chạy trên VPS

```
Trình duyệt ──HTTPS (Let's Encrypt)──> Caddy :443 ──HTTPS (tự ký)──> gateway :8443 ──HTTP nội bộ──> identity / task / ledger
                                        (container)                  (container)                       │         │       │
                                                                                                      MySQL ◄────┘       └──> Anvil
                                                                                                                 │
                                       máy follower (bên khác) ◄── swarm :4001, mạng IPFS riêng ──> kubo ◄────┘ (task đóng gói nhật ký, mục 11)
```

- **Chỉ Caddy mở cổng ra Internet** (80, 443). Gateway, MySQL, Anvil chỉ nghe `127.0.0.1` hoặc mạng
  docker; firewall `ufw` của VPS cũng chỉ mở 22, 80, 443. Ngoại lệ duy nhất: cổng swarm 4001 của node
  IPFS cho follower (mục 11), và cổng đó chỉ nói chuyện với node có swarm key.
- **Caddy** tự xin và tự gia hạn chứng chỉ Let's Encrypt cho tên miền, chuyển `http` sang `https`,
  chuyển cả WebSocket `/ws`. Cấu hình ở `deploy/Caddyfile`.
- **Gateway vẫn y như khi chạy ở máy**, chỉ khác hai biến: `PUBLIC_ORIGIN` (origin trình duyệt dùng) và
  `GATEWAY_TRUSTED_PROXY=private` (xem mục 7).

## 2. Máy chủ đang dùng

| Mục | Giá trị |
|---|---|
| Nhà cung cấp | Azure for Students (100$ credit, hết hạn 21/12/2027) |
| Máy | `taskledger-vps`, East Asia, B2als_v2 (2 vCPU, 4 GB RAM), Standard SSD 32 GB, Ubuntu 24.04 |
| IP | `20.205.105.6` (Static) |
| Đăng nhập | `ssh -i ~/.ssh/taskledger_vps taskleadger@20.205.105.6` (user có chữ **a**: taskl**ea**dger) |
| Chi phí | khoảng 45$/tháng nếu bật suốt (máy 38.4$ + ổ + IP). Auto-shutdown 01:00 mỗi đêm |

Máy tự tắt lúc 01:00 và **không tự bật lại**: trước khi demo vào Azure Portal bấm **Start**.

## 3. Chuẩn bị VPS (làm một lần, đã làm)

```bash
export DEBIAN_FRONTEND=noninteractive
sudo -E apt-get update && sudo -E apt-get -y upgrade
sudo -E apt-get -y install docker.io docker-compose-v2 git openssl ufw
# Swap 2 GB: lúc build giao diện cần nhiều RAM, có swap thì không bị hệ điều hành giết tiến trình
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
echo "/swapfile none swap sw 0 0" | sudo tee -a /etc/fstab
# Firewall: chỉ mở SSH và web
sudo ufw allow OpenSSH && sudo ufw allow 80/tcp && sudo ufw allow 443/tcp && sudo ufw allow 443/udp
sudo ufw --force enable
# Cho user chạy docker không cần sudo (đăng xuất rồi vào lại mới có hiệu lực)
sudo usermod -aG docker $USER
```

Không cần cài Node trên VPS: mọi thứ chạy trong container, các lệnh dưới đây dùng `docker compose` trực tiếp.

## 4. Tên miền

Let's Encrypt chỉ cấp chứng chỉ cho **tên miền**, không cấp cho IP trần. Chọn một trong hai:

- **duckdns.org (khuyên dùng, miễn phí)**: đăng nhập duckdns.org, tạo tên ví dụ `taskledger-abc`, điền IP
  `20.205.105.6`. Tên miền là `taskledger-abc.duckdns.org`.
- **sslip.io (không cần đăng ký)**: dùng luôn `20-205-105-6.sslip.io`, tên này tự trỏ về IP trong tên.
  Nhược điểm: dùng chung với rất nhiều người nên đôi khi bị Let's Encrypt giới hạn số chứng chỉ.

Kiểm tra tên miền đã trỏ đúng: `nslookup <tên miền>` phải ra `20.205.105.6`.

## 5. Lần deploy đầu tiên

Chạy trên VPS (sau khi `ssh` vào):

```bash
# 5.1 Lấy code. Repo private thì VPS cần "deploy key" chỉ đọc: chạy ssh-keygen -t ed25519 -f ~/.ssh/github_deploy
#     trên VPS, dán file .pub vào GitHub > repo > Settings > Deploy keys (không tick Allow write access),
#     rồi clone bằng địa chỉ git@github.com:... thay cho https://
git clone https://github.com/truongloc635/TaskLedger.git taskledger && cd taskledger

# 5.2 Tạo .env với mật khẩu, khóa NGẪU NHIÊN MỚI (dùng lại script của dự án, chạy bằng image node)
docker run --rm --user "$(id -u):$(id -g)" -v "$PWD":/app -w /app node:24-slim node scripts/init-env.mjs
chmod 600 .env
DOMAIN=taskledger-abc.duckdns.org   # sửa thành tên miền ở mục 4
sed -i "s|^DOMAIN=.*|DOMAIN=$DOMAIN|; s|^PUBLIC_ORIGIN=.*|PUBLIC_ORIGIN=https://$DOMAIN|; \
        s|^GATEWAY_TRUSTED_PROXY=.*|GATEWAY_TRUSTED_PROXY=private|; s|^DEMO_MODE=.*|DEMO_MODE=false|" .env

# 5.3 Chứng chỉ nội bộ cho gateway (chỉ Caddy nói chuyện với gateway nên tự ký là đủ, không cần mkcert)
mkdir -p certs
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 3650 \
  -subj "/CN=gateway" -addext "subjectAltName=DNS:gateway,DNS:localhost" \
  -keyout certs/localhost-key.pem -out certs/localhost.pem
chmod 600 certs/localhost-key.pem   # container chạy bằng user node (uid 1000), trùng uid user đầu tiên của VPS

# 5.4 Chạy hệ thống NHƯNG CHƯA bật Caddy: lúc này chưa ai ngoài vào được (gateway chỉ nghe 127.0.0.1)
docker compose --profile services up -d --build --wait
```

**5.5 Xóa tài khoản demo.** MySQL mới tạo tự chạy `database/04_seed_demo.sql`: 7 tài khoản mẫu, mật khẩu
ai cũng biết (`Matkhau@123`), có cả `admin`. Lên Internet thì phải xóa trước khi mở cổng:

```bash
docker compose exec mysql sh -c 'mysql -uroot -p"$MYSQL_ROOT_PASSWORD" taskledger_identity \
  -e "DELETE FROM users WHERE id LIKE '"'"'11111111-1111-4111-8111-%'"'"'; SELECT COUNT(*) AS so_tai_khoan FROM users;"'
```

Kết quả phải là `so_tai_khoan = 0`.

**5.6 Tạo admin thật.** Mật khẩu ít nhất 12 ký tự, gõ ẩn (`read -s`) để không lưu vào lịch sử lệnh:

```bash
read -rsp "Mật khẩu admin: " ADMIN_PASSWORD; echo
docker compose exec -e SEED_ADMIN_PASSWORD="$ADMIN_PASSWORD" identity node server/scripts/seed-admin.js
unset ADMIN_PASSWORD
```

**5.7 Bật Caddy, mở ra Internet:**

```bash
docker compose --profile services --profile deploy up -d --wait
docker compose --profile deploy logs caddy | grep -i certificate   # thấy "certificate obtained successfully" là xong
```

Mở `https://<tên miền>`, đăng nhập `admin` bằng mật khẩu vừa đặt: hệ thống bắt đổi mật khẩu và bật 2FA
ngay lần đầu.

## 6. Cập nhật khi sửa code

Ở máy mình: sửa code, chạy test, commit, push lên GitHub. Trên VPS:

```bash
cd ~/taskledger && git pull
docker compose --profile services --profile deploy up -d --build --wait
```

- Chỉ container có thay đổi mới khởi động lại; web gián đoạn vài giây. Build trên VPS mất 2–4 phút.
- **Dữ liệu không mất**: MySQL, file đính kèm, khóa ký, ví ledger, chứng chỉ Caddy đều nằm ở volume.
- **Có migration mới** (`database/09_....sql`): MySQL chỉ tự chạy file SQL lúc tạo DB lần đầu, nên phải
  **backup rồi chạy tay một lần** trước khi `up`:

```bash
docker compose exec -T mysql sh -c 'mysql -uroot -p"$MYSQL_ROOT_PASSWORD"' < database/09_ten_file.sql
```

**Quay về bản trước** khi bản mới lỗi:

```bash
git log --oneline -5                       # tìm mã commit bản chạy tốt
git checkout <mã-commit> && docker compose --profile services --profile deploy up -d --build --wait
git checkout main                          # sửa xong lỗi thì quay lại nhánh chính
```

## 7. Vì sao gateway cần GATEWAY_TRUSTED_PROXY (câu hỏi vấn đáp)

**Vấn đề:** khóa đăng nhập theo IP (M02), access log, cảnh báo IP lạ đều cần IP thật của trình duyệt.
Ở máy, trình duyệt nối thẳng vào gateway nên IP kết nối TCP là IP thật. Lên VPS, **Caddy** đứng giữa:
kết nối tới gateway là của Caddy, nếu không sửa thì mọi người dùng có chung IP của Caddy. Một người gõ sai
mật khẩu nhiều lần là khóa đăng nhập theo IP chặn **cả lớp**.

**Cách sửa** (`server/src/gateway/clientIp.js`): Caddy ghi IP trình duyệt vào header `X-Forwarded-For`.
Gateway chỉ đọc header đó khi kết nối đến từ proxy được tin (`GATEWAY_TRUSTED_PROXY=private`: dải IP mạng
docker), và lấy **IP cuối cùng** của header.

**Hỏi: sao không tin header từ mọi nơi?** Header do bên gửi tự đặt. Nếu gateway tin bất kỳ ai, kẻ tấn công
mỗi lần đoán mật khẩu lại gửi một IP giả khác, khóa theo IP vô dụng.

**Hỏi: sao lấy IP cuối mà không lấy IP đầu?** Mỗi proxy **nối thêm** IP nó thấy vào cuối header. Phần đầu
là thứ trình duyệt tự gửi (giả được), IP cuối do Caddy tự ghi. Caddy còn bỏ luôn header do trình duyệt gửi
vì trình duyệt không phải proxy nó tin.

**Hỏi: chạy ở máy có bị ảnh hưởng không?** Không. Mặc định `none`: gateway không tin ai, y như trước. Test:
`server/test/gatewayClientIp.test.js`.

**Hỏi: sao không cho gateway tự xin chứng chỉ Let's Encrypt luôn?** Phải tự viết phần xác minh tên miền,
gia hạn mỗi 60–90 ngày, xử lý lỗi; Caddy đã làm sẵn và được kiểm thử rộng rãi. Gateway giữ đúng việc của
nó (header bảo mật, CSRF, định tuyến), Caddy lo đúng việc chứng chỉ.

## 8. Vận hành hằng ngày

| Việc | Lệnh (trong `~/taskledger`) |
|---|---|
| Xem tình trạng | `docker compose --profile services --profile deploy ps` |
| Xem log | `docker compose --profile services --profile deploy logs -f --tail=100 caddy gateway identity task ledger` |
| Tắt hệ thống (giữ dữ liệu) | `docker compose --profile services --profile deploy down` |
| Backup DB | `docker compose exec mysql sh -c 'mysqldump -uroot -p"$MYSQL_ROOT_PASSWORD" --all-databases --single-transaction --routines --triggers --events' > backup-$(date +%F).sql` |
| Tải backup về máy mình | (chạy ở máy mình) `scp -i ~/.ssh/taskledger_vps taskleadger@20.205.105.6:taskledger/backup-*.sql .` |
| Dung lượng ổ | `df -h /` và `docker system df` (dọn image cũ: `docker image prune -f`) |

**Không bao giờ** chạy `docker compose down -v` trên VPS: `-v` xóa luôn volume, mất toàn bộ dữ liệu, ví
ledger và chứng chỉ.

## 9. Sự cố hay gặp

| Triệu chứng | Nguyên nhân, cách xử lý |
|---|---|
| Web không mở được, `ssh` cũng không vào | Máy đã tự tắt (01:00). Vào Azure Portal bấm **Start** |
| Caddy log `no such host` / `challenge failed` | Tên miền chưa trỏ về IP VPS (mục 4), hoặc cổng 80 bị chặn. Kiểm `nslookup`, `sudo ufw status` |
| Caddy log `DOMAIN` trống, site address rỗng | Quên đặt `DOMAIN` trong `.env` (mục 5.2) |
| Đăng nhập báo lỗi CSRF / chat không kết nối (403) | `PUBLIC_ORIGIN` không khớp đúng `https://<tên miền>` |
| Gateway không chạy, log `Chưa có chứng chỉ HTTPS` | Thiếu `certs/` (mục 5.3) |
| Gateway log `EACCES` khi đọc khóa | Chủ file `certs/localhost-key.pem` không phải uid 1000: `sudo chown 1000:1000 certs/*` |
| Build bị `Killed` | Hết RAM: kiểm swap đã bật (`free -h`) |
| Access log ghi mọi người cùng một IP 172.x | Quên `GATEWAY_TRUSTED_PROXY=private` (mục 7) |
| `up` báo `Hay dat IPFS_SWARM_KEY` | `.env` cũ chưa có biến của bản sao: chạy lại lệnh init-env ở mục 5.2 (chỉ thêm biến thiếu) |
| Follower báo `Chưa nối được tới /dns4/...:4001` | Chưa mở 4001/tcp ở NSG Azure hoặc `ufw`, hoặc thiếu `IPFS_SWARM_BIND=0.0.0.0` (mục 11) |

## 10. Giới hạn của bản deploy này

- **Anvil là chain thử nghiệm** chạy ngay trên VPS: mốc neo có giá trị minh họa, không phải bằng chứng
  công khai như mạng Ethereum thật. Đổi sang testnet công khai là việc riêng, chưa làm.
- Một máy duy nhất: máy tắt là web tắt. Không có cân bằng tải. Bản sao nhật ký trên IPFS (mục 11) giữ
  được nhật ký, tài khoản (phần công khai) và file, nhưng chưa có công cụ dựng lại (A GĐ3 bản sao).
- Backup làm bằng tay (mục 8), chưa có lịch tự động.
- Chỉ hỗ trợ chế độ tách service (`--profile services`). Bản chạy chung (`npm run dev`) không dùng để deploy.

## 11. Bản sao nhật ký trên IPFS (A GĐ1 bản sao)

task-service đóng các dòng nhật ký mới thành **gói** (kèm ảnh chụp nhiệm vụ ở dạng bản mã) mỗi 10 phút,
đưa lên node IPFS `ipfs` chạy trên VPS. Một **follower** ở máy khác kéo gói về, tự kiểm, rồi ghim lại.
Thiết kế và cách cài follower: `deploy/replica-follower/README.md`. Trên VPS làm một lần:

```bash
cd ~/taskledger && git pull
# 1. Thêm biến mới vào .env (IPFS_SWARM_KEY, REPLICA_FOLLOWER_TOKEN...): chỉ thêm biến thiếu, không đổi biến cũ
docker run --rm -v "$PWD":/app -w /app node:24-alpine node scripts/init-env.mjs
# 2. Mở cổng swarm cho follower
sed -i 's/^IPFS_SWARM_BIND=.*/IPFS_SWARM_BIND=0.0.0.0/' .env
sudo ufw allow 4001/tcp
# 3. Bảng sổ gói (backup trước như mục 6)
docker compose exec -T mysql sh -c 'mysql -uroot -p"$MYSQL_ROOT_PASSWORD"' < database/09_replica.sql
# 4. Chạy lại
docker compose --profile services --profile deploy up -d --build --wait
docker compose logs ipfs | grep -E 'private network|ready'
```

Ngoài `ufw`, **mở 4001/tcp ở NSG của Azure** (Portal → máy ảo → Networking → Add inbound port rule:
TCP 4001). Đây là thiết lập bảo mật của tài khoản Azure nên bạn tự làm.

Kiểm: sau 10 phút (hoặc bấm đóng gói trong trang quản trị ở GĐ4), `docker compose logs task | grep replica`
có dòng `Đã đưa ... gói lên IPFS`. Chép `IPFS_SWARM_KEY` và `REPLICA_FOLLOWER_TOKEN` từ `.env` của VPS
sang máy follower qua SSH.

**Vì sao mở thêm cổng mà không giảm an toàn:** 4001 là cổng libp2p. Mạng IPFS riêng (swarm key) mã hóa
và xác thực ngay lúc bắt tay; node không có khóa bị ngắt trước khi trao đổi được byte dữ liệu nào. API
quản trị node (5001) vẫn chỉ nghe trong mạng docker.
