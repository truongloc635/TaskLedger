// Tiện ích dùng chung cho test.
//
// testApp: app thật bọc thêm một lớp, CHỈ dùng trong test chức năng (đăng nhập, 2FA, phiên...):
//   - tự gắn cookie csrf và header X-CSRF-Token khớp nhau, như client M07 sẽ làm;
//   - mỗi request một IP giả khác nhau, để bộ giới hạn 10 request/phút/IP không làm hỏng các test
//     đăng nhập hàng chục lần mỗi phút.
// Hai lớp bảo vệ này có test riêng trong csrf.test.js và rateLimit.test.js, chạy trên app thật.
import express from 'express';
import { app } from '../src/app.js';

export const TEST_CSRF = 'csrf-cua-bo-test-0123456789abcdefghijklmnopq';
let seq = 0;

export const testApp = express()
  .use((req, _res, next) => {
    if (!req.headers['x-csrf-token']) req.headers['x-csrf-token'] = TEST_CSRF;
    // cookie-parser lấy giá trị xuất hiện đầu tiên: test tự đặt csrf thì giá trị của test được dùng
    req.headers.cookie = [req.headers.cookie, `csrf=${TEST_CSRF}`].filter(Boolean).join('; ');
    const n = seq++;
    Object.defineProperty(req, 'ip', { value: `198.18.${(n >> 8) & 255}.${n & 255}`, configurable: true });
    next();
  })
  .use(app);
