// Gateway (GĐ2 microservice): cửa DUY NHẤT trình duyệt nhìn thấy, cổng HTTPS 8443 như bản chạy chung.
//
// Gateway làm những việc CHUNG cho mọi service, để service không phải lặp lại:
//   - header bảo mật: helmet, CSP, HSTS, Permissions-Policy (y như app.js của bản chạy chung);
//   - Cache-Control: no-store cho /api;
//   - chặn CSRF ngay ở cửa (service kiểm thêm một lần nữa);
//   - định tuyến theo bảng routes.js, chuyển tiếp REST và WebSocket (/ws -> task-service);
//   - /api/v1/health: hỏi tình trạng từng service rồi gộp lại cho trang kiểm tra cài đặt.
// Gateway KHÔNG biết nghiệp vụ, không đọc database, không kiểm ai đăng nhập (service tự hỏi identity,
// xem platform/remoteAuth.js), không đọc body.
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
gatewayApp.set('trust proxy', false); // gateway là cửa ngoài cùng: IP là IP của kết nối TCP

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

gatewayApp.use(errorHandler);
