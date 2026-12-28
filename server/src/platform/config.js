// Đọc cấu hình từ file .env ở thư mục gốc. Thiếu biến bắt buộc thì dừng ngay.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
dotenv.config({ path: path.join(ROOT, '.env') });

// Mật khẩu MySQL của từng phần (MYSQL_IDENTITY_PASSWORD, MYSQL_TASK_PASSWORD) không nằm ở đây: chạy tách
// thì tiến trình identity không cần mật khẩu của task. Mỗi phần tự kiểm khi tạo kết nối (platform/pool.js).
const REQUIRED = ['MYSQL_HOST', 'MYSQL_PORT', 'JWT_SECRET', 'TOTP_ENC_KEY', 'ALLOWED_ORIGINS'];
// Chạy tách service thì bắt buộc có khóa nội bộ: thiếu thì API /internal mở cho mọi tiến trình trên máy.
if (process.env.TASKLEDGER_MODE === 'services') REQUIRED.push('INTERNAL_SERVICE_TOKEN');
const missing = REQUIRED.filter(k => !process.env[k]);
if (missing.length) {
  console.error('Thiếu biến trong .env: ' + missing.join(', ') + '. Chạy: npm run env:init');
  process.exit(1);
}
if (!/^[0-9a-f]{64}$/i.test(process.env.TOTP_ENC_KEY)) {
  console.error('TOTP_ENC_KEY phải là 64 ký tự hex (32 byte).');
  process.exit(1);
}

// Kết nối MySQL của một phần. Cùng máy chủ MySQL (MYSQL_HOST, MYSQL_PORT), khác schema và tài khoản.
function databaseConfig(name, defaultDatabase, defaultUser) {
  return {
    host: process.env.MYSQL_HOST,
    port: Number(process.env.MYSQL_PORT),
    database: process.env[`MYSQL_${name}_DATABASE`] || defaultDatabase,
    user: process.env[`MYSQL_${name}_USER`] || defaultUser,
    password: process.env[`MYSQL_${name}_PASSWORD`],
    passwordEnvName: `MYSQL_${name}_PASSWORD`,
    // MySQL 8 dùng caching_sha2_password: không có TLS thì client phải xin khóa RSA của server.
    // mysql2 3.x chặn việc này mặc định (chống MITM). Chỉ cho phép khi MySQL ở cùng máy (loopback),
    // vì khi đó không có đường mạng nào để kẻ tấn công chen vào. Máy chủ ở xa thì phải dùng TLS.
    // GĐ4: trong docker compose MySQL là container khác (MYSQL_HOST=mysql) nhưng nằm trong mạng docker
    // riêng, không ai ngoài các container của compose chen vào được, nên compose đặt
    // MYSQL_ALLOW_PUBLIC_KEY_RETRIEVAL=true. Máy chủ MySQL thật ở xa thì vẫn phải dùng TLS.
    allowPublicKeyRetrieval:
      ['127.0.0.1', 'localhost', '::1'].includes(process.env.MYSQL_HOST) ||
      process.env.MYSQL_ALLOW_PUBLIC_KEY_RETRIEVAL === 'true',
  };
}

// GĐ2 microservice: cổng nội bộ của từng service (chỉ nghe trên SERVICE_HOST, mặc định 127.0.0.1).
// URL có thể đặt riêng (GĐ4 chạy trong docker thì mỗi service một tên máy).
function serviceAddress(name, defaultPort) {
  const port = Number(process.env[`${name}_SERVICE_PORT`] || defaultPort);
  return { port, url: process.env[`${name}_SERVICE_URL`] || `http://127.0.0.1:${port}` };
}

export const config = Object.freeze({
  port: Number(process.env.SERVER_PORT || 8443),
  // GĐ2 microservice: 'monolith' (mặc định) = mọi phần chạy chung một tiến trình, gọi nhau bằng hàm;
  // 'services' = gateway + identity/task/ledger mỗi phần một tiến trình, gọi nhau qua HTTP nội bộ.
  mode: process.env.TASKLEDGER_MODE === 'services' ? 'services' : 'monolith',
  // Khóa chung giữa các service: API /internal chỉ nhận lời gọi có đúng khóa này (header X-Internal-Token).
  internalToken: process.env.INTERNAL_SERVICE_TOKEN || '',
  serviceHost: process.env.SERVICE_HOST || '127.0.0.1',
  // GĐ4: service tin X-Forwarded-For từ máy nào: 'loopback' (cùng máy) hay 'private' (mạng docker).
  // Xem platform/trustedProxy.js.
  trustedProxy: process.env.TRUSTED_PROXY === 'private' ? 'private' : 'loopback',
  // Deploy VPS: GATEWAY tin X-Forwarded-For từ proxy đứng trước nó (Caddy lo HTTPS thật) hay không.
  // 'none' (mặc định): gateway là cửa ngoài cùng, như chạy ở máy. 'loopback' / 'private': có Caddy
  // cùng máy / trong mạng docker. Xem gateway/clientIp.js.
  gatewayTrustedProxy: ['loopback', 'private'].includes(process.env.GATEWAY_TRUSTED_PROXY)
    ? process.env.GATEWAY_TRUSTED_PROXY
    : 'none',
  // GĐ4: thư mục bản build của client (client/dist). Có thì gateway phục vụ luôn giao diện ở cổng
  // HTTPS, không cần Vite (chạy trong docker). Để trống thì như cũ: giao diện do Vite ở cổng 5173.
  clientDistDir: process.env.CLIENT_DIST_DIR ? path.resolve(ROOT, process.env.CLIENT_DIST_DIR) : '',
  services: {
    identity: serviceAddress('IDENTITY', 8601),
    task: serviceAddress('TASK', 8602),
    ledger: serviceAddress('LEDGER', 8603),
  },
  certFile: path.join(ROOT, 'certs', 'localhost.pem'),
  keyFile: path.join(ROOT, 'certs', 'localhost-key.pem'),
  allowedOrigins: process.env.ALLOWED_ORIGINS.split(',').map(s => s.trim()),
  demoMode: process.env.DEMO_MODE === 'true',
  uploadDir: path.resolve(ROOT, process.env.UPLOAD_DIR || 'server/uploads'),
  // A GĐ7: khóa ký biên nhận và mốc neo của server. Chưa có file thì server tự sinh ở lần chạy đầu.
  serverSigningKeyFile: path.resolve(
    ROOT,
    process.env.SERVER_SIGNING_KEY_FILE || 'server/keys/server-signing-key.pem',
  ),
  // Thư mục mặc định của lệnh xuất mốc neo (npm run anchor:export -w server).
  anchorDir: path.resolve(ROOT, process.env.ANCHOR_DIR || 'anchors'),
  // A GĐ3 microservice: neo mốc chuỗi nhật ký lên chain Anvil (docker compose, service anvil).
  ledger: {
    rpcUrl: process.env.LEDGER_RPC_URL || 'http://127.0.0.1:8545',
    // Khóa ví server: chưa có file thì tự sinh, giống khóa ký ở trên. Không để trong MySQL.
    walletKeyFile: path.resolve(ROOT, process.env.LEDGER_WALLET_KEY_FILE || 'server/keys/ledger-wallet.key'),
    // Địa chỉ contract đã triển khai trên chain nào, để lần chạy sau dùng lại.
    deploymentFile: path.resolve(
      ROOT,
      process.env.LEDGER_DEPLOYMENT_FILE || 'server/keys/ledger-deployment.json',
    ),
    // Bao nhiêu phút neo một lần (chỉ neo khi có dòng nhật ký mới). 0 là tắt job, chỉ neo bằng nút.
    anchorIntervalMinutes: Number(process.env.LEDGER_ANCHOR_INTERVAL_MINUTES ?? 10),
  },
  // A GĐ1 bản sao: đóng nhật ký thành gói, đưa lên mạng IPFS riêng để node của bên khác giữ bản sao.
  replica: {
    // HTTP API của node IPFS (kubo) cạnh server. Chỉ mở trong máy / mạng docker, không ra Internet.
    ipfsApiUrl: process.env.REPLICA_IPFS_API_URL || 'http://127.0.0.1:5001',
    // Bao nhiêu phút đóng gói một lần (chỉ khi có dòng nhật ký mới). 0 là tắt job, chỉ đóng bằng nút.
    intervalMinutes: Number(process.env.REPLICA_INTERVAL_MINUTES ?? 10),
    // Khóa follower gửi kèm khi hỏi gói mới nhất (GET /api/v1/replica/head). Trống thì tắt API đó.
    followerToken: process.env.REPLICA_FOLLOWER_TOKEN || '',
    // Tối đa bao nhiêu dòng nhật ký một gói: gói nhỏ thì follower kéo về nhanh, lỗi giữa chừng mất ít.
    maxEventsPerBundle: 500,
  },
  jwtSecret: process.env.JWT_SECRET,
  totpEncKey: Buffer.from(process.env.TOTP_ENC_KEY, 'hex'),
  // GĐ2c: mỗi phần một schema, một tài khoản MySQL (database/08_split_schemas.sql).
  databases: {
    identity: databaseConfig('IDENTITY', 'taskledger_identity', 'identity_app'),
    task: databaseConfig('TASK', 'taskledger_task', 'task_app'),
  },
});
