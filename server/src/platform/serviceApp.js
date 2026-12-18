// Khung app Express dùng chung cho identity-, task-, ledger-service khi chạy TÁCH (GĐ2 microservice).
//
// Service đứng SAU gateway: gateway lo HTTPS, header bảo mật (helmet, CSP), giới hạn kích thước... Mỗi
// service chỉ nghe HTTP thường trên SERVICE_HOST (127.0.0.1; trong docker là 0.0.0.0 của container) và
// lo phần của mình. Những việc vẫn làm lại ở đây:
//   - trust proxy: tin X-Forwarded-For CHỈ khi request đến từ gateway (cùng máy, hoặc mạng docker khi
//     TRUSTED_PROXY=private, xem trustedProxy.js), để req.ip là IP thật của trình duyệt (giới hạn đăng
//     nhập theo IP, nhật ký truy cập, vé WebSocket). Request từ nơi khác thì bỏ qua header đó.
//   - CSRF: gateway đã kiểm, service kiểm thêm lần nữa (cùng cookie, cùng header gateway chuyển nguyên).
//   - GET /internal/health cho gateway hỏi tình trạng (có khóa nội bộ).
import http from 'node:http';
import express from 'express';
import cookieParser from 'cookie-parser';
import { csrf } from './csrf.js';
import { errorHandler } from './http.js';
import { requireInternalToken } from './internalHttp.js';
import { config } from './config.js';
import { expressTrustProxy } from './trustedProxy.js';

/**
 * @param {object} options
 * @param {string} options.name  tên service, hiện trong log
 * @param {(app: import('express').Express) => void} options.mountRoutes  gắn router /api/v1/... và /internal
 * @param {() => Promise<object>} options.checkHealth  trả { ok, ... }
 */
export function makeServiceApp({ name, mountRoutes, checkHealth }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', expressTrustProxy); // GĐ4: cùng máy hay mạng docker, xem trustedProxy.js
  app.use(express.json({ limit: '64kb' }));
  app.use(cookieParser());
  app.use('/api', (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  app.use('/api', csrf);
  app.get('/internal/health', requireInternalToken, async (_req, res) => {
    res.json({ result: { service: name, ...(await checkHealth()) } });
  });
  mountRoutes(app);
  app.use((_req, res) => res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Không tìm thấy.' } }));
  app.use(errorHandler);
  return app;
}

/** Tạo server HTTP cho app và nghe trên SERVICE_HOST:port. Trả về server (task gắn thêm WebSocket). */
export function listenService(name, app, port, onListening = () => {}) {
  const server = http.createServer(app);
  server.listen(port, config.serviceHost, () => {
    console.log(`[${name}-service] chạy tại http://${config.serviceHost}:${port}`);
    onListening(server);
  });
  return server;
}
