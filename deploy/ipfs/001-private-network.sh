#!/bin/sh
# A GĐ1 bản sao: biến node kubo thành node của MẠNG IPFS RIÊNG. Image ipfs/kubo chạy mọi file
# /container-init.d/*.sh ở MỖI lần khởi động, trước khi bật daemon, nên đổi IPFS_SWARM_KEY trong .env
# rồi khởi động lại là node dùng khóa mới.
#
# Vì sao mạng riêng: gói bản sao chứa bản mã nhiệm vụ và siêu dữ liệu (ai làm gì, lúc nào). Mạng IPFS
# công khai thì ai biết CID cũng tải được, và không thu hồi được. Mạng riêng (swarm key) chỉ nói chuyện
# với node có cùng khóa: node VPS và node follower của bên giữ bản sao.
set -e

if [ -z "$IPFS_SWARM_KEY_HEX" ]; then
  echo "[ipfs] Thiếu IPFS_SWARM_KEY (64 ký tự hex) trong .env. Chạy: npm run env:init" >&2
  exit 1
fi

# swarm.key theo định dạng của libp2p (pre-shared key). Xóa rồi ghi lại vì file cũ có quyền 400.
rm -f "$IPFS_PATH/swarm.key"
printf '/key/swarm/psk/1.0.0/\n/base16/\n%s\n' "$IPFS_SWARM_KEY_HEX" > "$IPFS_PATH/swarm.key"
chmod 400 "$IPFS_PATH/swarm.key"

# Không nối vào các node khởi động công khai của mạng IPFS chung
ipfs bootstrap rm --all > /dev/null
# Chỉ tìm đường qua DHT của chính mạng riêng. Mặc định ("auto") còn hỏi máy chủ định tuyến HTTP công
# khai (cid.contact): như vậy là báo CID của gói ra Internet.
ipfs config Routing.Type dht
# Không dò node trong mạng LAN (mDNS): node chỉ nối tới các node được chỉ định
ipfs config --json Discovery.MDNS.Enabled false
# Cổng HTTP gateway (đọc file qua trình duyệt) chỉ nghe trong container: không ai cần nó
ipfs config Addresses.Gateway /ip4/127.0.0.1/tcp/8080
# Mạng riêng chỉ chạy được qua TCP: tắt các tính năng kubo báo không hợp với swarm key (AutoTLS xin
# chứng chỉ công khai, WebSocket dùng chung cổng TCP)
ipfs config --json AutoTLS.Enabled false
ipfs config --json Swarm.Transports.Network.Websocket false
# Giới hạn dung lượng lưu trữ của node: mỗi gói nhật ký chỉ vài KB tới vài MB
ipfs config Datastore.StorageMax 5GB

# Node bạn (follower) có địa chỉ cố định thì ghi vào IPFS_PEERS (cách nhau dấu phẩy) để luôn giữ kết nối
if [ -n "$IPFS_PEERS" ]; then
  peers_json="["
  separator=""
  for address in $(echo "$IPFS_PEERS" | tr ',' ' '); do
    peer_id="${address##*/p2p/}"
    peer_addr="${address%/p2p/*}"
    peers_json="$peers_json$separator{\"ID\":\"$peer_id\",\"Addrs\":[\"$peer_addr\"]}"
    separator=","
  done
  ipfs config --json Peering.Peers "$peers_json]"
else
  ipfs config --json Peering.Peers '[]'
fi

echo "[ipfs] Mạng IPFS riêng: đã đặt swarm key, bỏ bootstrap công khai, định tuyến chỉ qua DHT riêng."
