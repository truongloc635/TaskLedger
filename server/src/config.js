// Đọc cấu hình từ file .env ở thư mục gốc và shared/contract.json. Thiếu biến bắt buộc thì dừng ngay.
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
dotenv.config({ path: path.join(ROOT, '.env') });

const REQUIRED = [
  'MYSQL_HOST',
  'MYSQL_PORT',
  'MYSQL_DATABASE',
  'MYSQL_USER',
  'MYSQL_PASSWORD',
  'JWT_SECRET',
  'TOTP_ENC_KEY',
  'CHAIN_RPC_URL',
  'REGISTRAR_PRIVATE_KEY',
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

const contractFile = path.join(ROOT, 'shared', 'contract.json');
const contract = existsSync(contractFile) ? JSON.parse(readFileSync(contractFile, 'utf8')) : null;

export const config = Object.freeze({
  port: Number(process.env.SERVER_PORT || 8443),
  certFile: path.join(ROOT, 'certs', 'localhost.pem'),
  keyFile: path.join(ROOT, 'certs', 'localhost-key.pem'),
  allowedOrigins: process.env.ALLOWED_ORIGINS.split(',').map(s => s.trim()),
  demoMode: process.env.DEMO_MODE === 'true',
  uploadDir: path.resolve(ROOT, process.env.UPLOAD_DIR || 'server/uploads'),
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
  chain: {
    rpcUrl: process.env.CHAIN_RPC_URL,
    registrarKey: process.env.REGISTRAR_PRIVATE_KEY,
    address: contract?.address || process.env.CONTRACT_ADDRESS || null,
    abi: contract?.abi || null,
    // Block chứa giao dịch deploy (M03 ghi vào contract.json). Đọc sự kiện từ block này thay vì block 0:
    // trước đó contract chưa tồn tại nên không thể có sự kiện nào.
    deployBlock: contract?.deployBlock ?? 0,
  },
});
