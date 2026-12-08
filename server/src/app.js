// Ứng dụng Express. Mỗi gói gắn router của mình vào chỗ đánh dấu TODO.
import express from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { health } from './routes/health.js';
import { authRouter } from './routes/auth.js';
import { config } from './config.js';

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
        connectSrc: ["'self'", `wss://localhost:${config.port}`, config.chain.rpcUrl],
        objectSrc: ["'none'"],
        baseUri: ["'none'"],
        frameAncestors: ["'none'"],
      },
    },
    referrerPolicy: { policy: 'no-referrer' },
  }),
);
app.use(express.json({ limit: '64kb' }));
app.use(cookieParser());

app.use('/api/v1/health', health);
app.use('/api/v1/auth', authRouter);
// TODO M02: app.use('/api/v1/admin', adminRouter);
// TODO M04: app.use('/api/v1/wallet', walletRouter);
// TODO M05: app.use('/api/v1/tasks', tasksRouter); app.use('/api/v1/attachments', attachmentsRouter);
// TODO M08: app.use('/api/v1/ws-ticket', wsTicketRouter);
// TODO M09: app.use('/api/v1/admin', securityAdminRouter);

app.use('/api', (_req, res) =>
  res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Không tìm thấy.' } }),
);

// Lỗi không lường trước: chỉ trả mã chung, chi tiết ghi log server (mục 10.4)
// Express nhận diện middleware xử lý lỗi nhờ đủ 4 tham số, nên giữ _next dù không dùng.
app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ error: { code: 'INTERNAL', message: 'Lỗi hệ thống. Thử lại sau.' } });
});
