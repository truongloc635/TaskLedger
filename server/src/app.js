// Ứng dụng Express. Mỗi gói gắn router của mình vào chỗ đánh dấu TODO.
import express from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { health } from './routes/health.js';
import { authRouter, meRouter, usersRouter, adminUsersRouter, csrf } from './identity/index.js';
import {
  auditAdminRouter,
  tasksRouter,
  archiveRouter,
  attachmentsRouter,
  wsTicketRouter,
  serverKeyRouter,
  replicaAdminRouter,
  replicaFollowerRouter,
} from './task/index.js';
import { ledgerAdminRouter } from './ledger/index.js';
import { errorHandler } from './platform/http.js';
import { config } from './platform/config.js';

export const app = express();
app.disable('x-powered-by');
app.set('trust proxy', false);

// Header bảo mật và CSP theo mục 10.4 tài liệu thiết kế
app.use(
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
    // HTTPS bắt buộc (mục 10.4): trình duyệt tự đổi http → https trong 1 năm. Không preload vì
    // chỉ chạy trên localhost.
    strictTransportSecurity: { maxAge: 31_536_000, includeSubDomains: true },
  }),
);
// helmet chưa có Permissions-Policy: tắt camera, micro, vị trí (mục 10.4)
app.use((_req, res, next) => {
  res.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
});
app.use(express.json({ limit: '64kb' }));
app.use(cookieParser());
// API trả dữ liệu theo người dùng, có lúc là bí mật (mật khẩu tạm, bí mật 2FA, khóa bí mật đã bọc):
// cấm trình duyệt và proxy lưu bộ nhớ đệm (OWASP ASVS 8.2.1).
app.use('/api', (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
// CSRF đặt TRƯỚC mọi router /api (đặt sau thì router đã xử lý xong, middleware không còn tác dụng)
//Đảm bào mọi lệnh gọi đều bắt nguồn từ frontend của bạn không thì NHOTS
app.use('/api', csrf);

app.use('/api/v1/health', health);
app.use('/api/v1/auth', authRouter);
app.use('/api/v1/me', meRouter);
app.use('/api/v1/admin', adminUsersRouter);
app.use('/api/v1/admin', auditAdminRouter); // nhật ký nhiệm vụ (phần nhiệm vụ)
app.use('/api/v1/admin', ledgerAdminRouter); // A GĐ3: neo mốc chuỗi nhật ký lên chain (phần ledger)
app.use('/api/v1/admin', replicaAdminRouter); // A GĐ1 bản sao: gói nhật ký trên IPFS (phần nhiệm vụ)
app.use('/api/v1/tasks', tasksRouter); // M05
app.use('/api/v1/users', usersRouter); // M05
app.use('/api/v1/archive', archiveRouter); // M05
app.use('/api/v1/attachments', attachmentsRouter); // M05
app.use('/api/v1/ws-ticket', wsTicketRouter); // M08
app.use('/api/v1/server-key', serverKeyRouter); // A GĐ7: khóa công khai kiểm biên nhận
app.use('/api/v1/replica', replicaFollowerRouter); // A GĐ1 bản sao: node follower hỏi gói mới nhất
// TODO M09: app.use('/api/v1/admin', securityAdminRouter);

app.use('/api', (_req, res) =>
  res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Không tìm thấy.' } }),
);

// Mọi lỗi trả dạng { error: { code, message } }; lỗi không lường trước chỉ trả mã chung (mục 10.4)
app.use(errorHandler);
