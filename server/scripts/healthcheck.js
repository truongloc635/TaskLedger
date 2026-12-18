// GĐ4: lệnh healthcheck của docker compose: node server/scripts/healthcheck.js <gateway|identity|task|ledger>
// Thoát mã 0 = khỏe, 1 = chưa khỏe. Compose dựa vào đây để chờ service này khỏe rồi mới bật service
// phụ thuộc vào nó (task chờ identity, gateway chờ cả ba), và để npm run services:up --wait biết lúc xong.
import https from 'node:https';
import { config } from '../src/platform/config.js';
import { INTERNAL_TOKEN_HEADER } from '../src/platform/internalHttp.js';

const name = process.argv[2];

async function checkService(serviceName) {
  const { port } = config.services[serviceName];
  const response = await fetch(`http://127.0.0.1:${port}/internal/health`, {
    headers: { [INTERNAL_TOKEN_HEADER]: config.internalToken },
  });
  const body = await response.json();
  return Boolean(body.result?.ok);
}

// Gateway: hỏi /api/v1/health qua HTTPS. Chứng chỉ do mkcert ký, CA của mkcert không có trong container
// nên không kiểm chứng chỉ, chỉ chấp nhận vì đây là gọi vào CHÍNH container này (127.0.0.1).
function checkGateway() {
  return new Promise(resolve => {
    const request = https.get(
      { host: '127.0.0.1', port: config.port, path: '/api/v1/health', rejectUnauthorized: false },
      response => {
        let text = '';
        response.on('data', chunk => (text += chunk));
        response.on('end', () => {
          try {
            resolve(Boolean(JSON.parse(text).ok));
          } catch {
            resolve(false);
          }
        });
      },
    );
    request.on('error', () => resolve(false));
    request.setTimeout(2500, () => request.destroy());
  });
}

try {
  const healthy = name === 'gateway' ? await checkGateway() : await checkService(name);
  process.exit(healthy ? 0 : 1);
} catch {
  process.exit(1);
}
