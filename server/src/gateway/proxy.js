// Chuyển tiếp request từ gateway sang service (GĐ2 microservice). Viết tay bằng node:http thay vì dùng
// thư viện proxy: chỉ cần chừng này dòng, và đọc được từng bước gateway làm gì với request.
//
// Header được sửa:
//   - X-Forwarded-For: GHI ĐÈ bằng IP của trình duyệt (clientIp.js: IP kết nối, hoặc IP do Caddy ghi khi
//     deploy VPS). Không nối thêm vào giá trị trình duyệt gửi, vì giá trị đó ai cũng tự đặt được (giả IP
//     để né giới hạn đăng nhập).
//   - X-Forwarded-Proto: https (service biết request gốc là HTTPS).
//   - Bỏ header "hop-by-hop" (Connection, Keep-Alive...): chúng chỉ có nghĩa cho một chặng kết nối.
// Body đi thẳng theo luồng (pipe), gateway không đọc, không giới hạn: service tự giới hạn (64 KB JSON,
// file đính kèm theo multer).
import http from 'node:http';
import { clientIpOf } from './clientIp.js';

const HOP_BY_HOP_HEADERS = [
  'connection',
  'keep-alive',
  'proxy-connection',
  'transfer-encoding',
  'upgrade',
  'te',
  'trailer',
];

function forwardedHeaders(req) {
  const headers = { ...req.headers };
  for (const name of HOP_BY_HOP_HEADERS) delete headers[name];
  headers['x-forwarded-for'] = clientIpOf(req);
  headers['x-forwarded-proto'] = 'https';
  return headers;
}

const unavailableBody = JSON.stringify({
  error: { code: 'SERVICE_UNAVAILABLE', message: 'Hệ thống đang bận, vui lòng thử lại sau.' },
});

/** Chuyển một request HTTP thường tới service ở targetUrl (http://127.0.0.1:8602). */
export function proxyRequest(req, res, targetUrl) {
  const target = new URL(targetUrl);
  const proxyReq = http.request({
    hostname: target.hostname,
    port: target.port,
    method: req.method,
    path: req.originalUrl ?? req.url,
    headers: forwardedHeaders(req),
  });
  proxyReq.on('response', proxyRes => {
    const headers = { ...proxyRes.headers };
    for (const name of HOP_BY_HOP_HEADERS) delete headers[name];
    res.writeHead(proxyRes.statusCode, headers);
    proxyRes.pipe(res);
  });
  proxyReq.on('error', error => {
    console.error(
      `[gateway] Không chuyển được ${req.method} ${req.originalUrl} tới ${targetUrl}:`,
      error.message,
    );
    if (!res.headersSent) {
      res.writeHead(503, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    }
    res.end(unavailableBody);
  });
  req.pipe(proxyReq);
}

/**
 * Chuyển một kết nối WebSocket (request "Upgrade") tới service. Gửi request upgrade sang service:
 *   - service đồng ý (101): gửi lại dòng 101 cho trình duyệt rồi nối hai socket với nhau, từ đó gateway
 *     chỉ chép byte qua lại, không đọc frame nào;
 *   - service từ chối (401 vé sai, 403 Origin lạ...): chép nguyên câu trả lời về trình duyệt rồi đóng.
 */
export function proxyUpgrade(req, clientSocket, head, targetUrl) {
  const target = new URL(targetUrl);
  const headers = {
    ...req.headers,
    'x-forwarded-for': clientIpOf(req),
    'x-forwarded-proto': 'https',
  };
  const proxyReq = http.request({
    hostname: target.hostname,
    port: target.port,
    path: req.url,
    method: 'GET',
    headers,
  });

  proxyReq.on('upgrade', (proxyRes, serviceSocket, serviceHead) => {
    const headerLines = Object.entries(proxyRes.headers).flatMap(([name, value]) =>
      (Array.isArray(value) ? value : [value]).map(item => `${name}: ${item}`),
    );
    clientSocket.write(`HTTP/1.1 101 Switching Protocols\r\n${headerLines.join('\r\n')}\r\n\r\n`);
    if (serviceHead?.length) clientSocket.write(serviceHead);
    if (head?.length) serviceSocket.write(head);
    serviceSocket.pipe(clientSocket).pipe(serviceSocket);
    // Một bên đóng hay lỗi thì đóng luôn bên kia, không để socket treo.
    serviceSocket.on('error', () => clientSocket.destroy());
    clientSocket.on('error', () => serviceSocket.destroy());
    serviceSocket.on('close', () => clientSocket.destroy());
    clientSocket.on('close', () => serviceSocket.destroy());
  });

  proxyReq.on('response', proxyRes => {
    clientSocket.write(
      `HTTP/1.1 ${proxyRes.statusCode} ${proxyRes.statusMessage}\r\nConnection: close\r\n\r\n`,
    );
    clientSocket.destroy();
    proxyRes.resume();
  });

  proxyReq.on('error', error => {
    console.error(`[gateway] Không chuyển được WebSocket tới ${targetUrl}:`, error.message);
    clientSocket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
  });
  proxyReq.end();
}
