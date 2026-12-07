// Chạy trước "npm run dev": Hardhat khởi động lại là chain mới tinh, nên xóa contract.json cũ
// để server chờ bản deploy mới thay vì dùng địa chỉ contract không còn tồn tại.
import { rmSync } from 'node:fs';
import path from 'node:path';
import { ROOT } from './lib.mjs';

rmSync(path.join(ROOT, 'shared', 'contract.json'), { force: true });
