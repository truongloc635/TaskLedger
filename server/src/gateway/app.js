// Gateway (GĐ2 microservice): cửa DUY NHẤT trình duyệt nhìn thấy, cổng HTTPS 8443 như bản chạy chung.
//
// Gateway làm những việc CHUNG cho mọi service, để service không phải lặp lại:
//   - header bảo mật: helmet, CSP, HSTS, Permissions-Policy (y như app.js của bản chạy chung);
//   - Cache-Control: no-store cho /api;
//   - chặn CSRF ngay ở cửa (service kiểm thêm một lần nữa);
//   - định tuyến theo bảng routes.js, chuyển tiếp REST và WebSocket (/ws -> task-service);
//   - /api/v1/health: hỏi tình trạng từng service rồi gộp lại cho trang kiểm tra cài đặt.
//   - GĐ4: phục vụ bản build của giao diện (client/dist) nếu có CLIENT_DIST_DIR.
// Gateway KHÔNG biết nghiệp vụ, không đọc database, không kiểm ai đăng nhập (service tự hỏi identity,
// xem platform/remoteAuth.js), không đọc body.
import path from 'node:path';
import express from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { csrf } from '../platform/csrf.js';
import { config } from '../platform/config.js';
import { errorHandler } from '../platform/http.js';
import { makeInternalClient } from '../platform/internalHttp.js';
import { serviceForPath } from './routes.js';
import { proxyRequest } from './proxy.js';

const SERVICE_NAMES = ['identity', 'task', 'ledger'];
const healthClients = Object.fromEntries(
  SERVICE_NAMES.map(name => [name, makeInternalClient(name, config.services[name].url)]),
);

export const gatewayApp = express();
gatewayApp.disable('x-powered-by');
// Express không tự đọc X-Forwarded-For ở gateway: IP thật do clientIp.js xác định (chỉ tin Caddy khi
// có GATEWAY_TRUSTED_PROXY), gateway cũng không dùng req.ip vào việc gì khác.
gatewayApp.set('trust proxy', false);

gatewayApp.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        connectSrc: ["'self'", `wss://localhost:${config.port}`],
        objectSrc: ["'none'"],
        baseUri: ["'none'"],
        frameAncestors: ["'none'"],
      },
    },
    referrerPolicy: { policy: 'no-referrer' },
    strictTransportSecurity: { maxAge: 31_536_000, includeSubDomains: true },
  }),
);
gatewayApp.use((_req, res, next) => {
  res.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
});
gatewayApp.use('/api', (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
// cookie-parser chỉ đọc header Cookie (cho CSRF), không đụng body: body vẫn đi nguyên sang service.
gatewayApp.use(cookieParser());
gatewayApp.use('/api', csrf);

gatewayApp.get('/api/v1/health', async (_req, res) => {
  const results = await Promise.all(
    SERVICE_NAMES.map(name => healthClients[name].get('/internal/health').catch(() => ({ ok: false }))),
  );
  const services = Object.fromEntries(
    SERVICE_NAMES.map((name, index) => [name, Boolean(results[index]?.ok)]),
  );
  res.json({
    ok: Object.values(services).every(Boolean),
    db: Boolean(results[0]?.db && results[1]?.db),
    demoMode: config.demoMode,
    services,
    time: new Date().toISOString(),
  });
});

gatewayApp.use('/api', (req, res, next) => {
  const service = serviceForPath(req.originalUrl.split('?')[0]);
  if (!service) {
    return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Không tìm thấy.' } });
  }
  try {
    proxyRequest(req, res, config.services[service].url);
  } catch (error) {
    next(error);
  }
});

// GĐ4: phục vụ giao diện đã build (client/dist) khi có CLIENT_DIST_DIR (bản chạy trong docker). Như vậy
// trình duyệt chỉ cần một cổng HTTPS cho cả giao diện, API và WebSocket, không cần Vite ở cổng 5173.
// Đặt SAU /api để đường dẫn API không bao giờ bị hiểu nhầm thành file tĩnh.
if (config.clientDistDir) {
  // index: false để mọi trang (kể cả "/") đi qua hàm bên dưới, gửi index.html với no-cache: bản build
  // mới thì trình duyệt tải lại ngay. File trong assets/ có mã băm trong tên nên cho cache lâu.
  gatewayApp.use(express.static(config.clientDistDir, { index: false, maxAge: '1y', immutable: true }));
  // Client dùng BrowserRouter: /tasks/123 không phải file thật, trả index.html để React tự định tuyến.
  gatewayApp.get('*', (_req, res) => {
    res.set('Cache-Control', 'no-cache');
    res.sendFile(path.join(config.clientDistDir, 'index.html'));
  });
}

gatewayApp.use(errorHandler);
