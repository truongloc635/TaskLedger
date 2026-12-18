// Đọc cấu hình từ file .env ở thư mục gốc. Thiếu biến bắt buộc thì dừng ngay.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
dotenv.config({ path: path.join(ROOT, '.env') });

const REQUIRED = [
  'MYSQL_HOST',
  'MYSQL_PORT',
  'MYSQL_DATABASE',
  'MYSQL_USER',
  'MYSQL_PASSWORD',
  'JWT_SECRET',
  'TOTP_ENC_KEY',
  'ALLOWED_ORIGINS',
];
const missing = REQUIRED.filter(k => !process.env[k]);
if (missing.length) {
  console.error('Thiếu biến trong .env: ' + missing.join(', ') + '. Chạy: npm run env:init');
  process.exit(1);
}
if (!/^[0-9a-f]{64}$/i.test(process.env.TOTP_ENC_KEY)) {
  console.error('TOTP_ENC_KEY phải là 64 ký tự hex (32 byte).');
  process.exit(1);
}

export const config = Object.freeze({
  port: Number(process.env.SERVER_PORT || 8443),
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
  jwtSecret: process.env.JWT_SECRET,
  totpEncKey: Buffer.from(process.env.TOTP_ENC_KEY, 'hex'),
  mysql: {
    host: process.env.MYSQL_HOST,
    port: Number(process.env.MYSQL_PORT),
    database: process.env.MYSQL_DATABASE,
    user: process.env.MYSQL_USER,
    password: process.env.MYSQL_PASSWORD,
    // MySQL 8 dùng caching_sha2_password: không có TLS thì client phải xin khóa RSA của server.
    // mysql2 3.x chặn việc này mặc định (chống MITM). Chỉ cho phép khi MySQL ở cùng máy (loopback),
    // vì khi đó không có đường mạng nào để kẻ tấn công chen vào. Máy chủ ở xa thì phải dùng TLS.
    allowPublicKeyRetrieval: ['127.0.0.1', 'localhost', '::1'].includes(process.env.MYSQL_HOST),
  },
});
