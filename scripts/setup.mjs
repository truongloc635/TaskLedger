// Cài đặt bằng một lệnh (README mục 3). Gọi qua setup.cmd, setup.ps1 hoặc setup.sh.
// Chạy lại nhiều lần không sao: bước nào đã xong thì bỏ qua hoặc không đổi gì.
//   node scripts/setup.mjs              cài đủ 7 bước, MySQL chạy bằng Docker
//   node scripts/setup.mjs --no-docker  bỏ bước 5, 6 (tự cài MySQL 8, xem database/README.md)
import { spawnSync } from 'node:child_process';
import { ROOT, ok, bad, info } from './lib.mjs';

const noDocker = process.argv.includes('--no-docker');

// Lệnh là chuỗi cố định trong file này, không ghép dữ liệu người dùng, nên dùng shell an toàn
// (Windows cần shell để chạy npm.cmd).
function sh(cmd) {
  const r = spawnSync(cmd, { cwd: ROOT, stdio: 'inherit', shell: true });
  return r.status === 0;
}

const steps = [
  ['Kiểm tra công cụ và cổng', `node scripts/check-env.mjs${noDocker ? ' --no-docker' : ''}`],
  ['Tạo .env với mật khẩu và khóa ngẫu nhiên', 'node scripts/init-env.mjs'],
  ['Cài thư viện cho 5 workspace (npm install)', 'npm install'],
  ['Tạo chứng chỉ HTTPS cho localhost (mkcert)', 'node scripts/gen-certs.mjs'],
  ['Khởi động MySQL 8 bằng Docker', 'docker compose --env-file .env up -d --wait', true],
  ['Đặt mật khẩu cho tài khoản MySQL taskledger_app', 'node scripts/db-password.mjs', true],
  ['Biên dịch smart contract', 'npm run compile -w contracts'],
];

console.log(`\nCài đặt TaskLedger${noDocker ? ' (không dùng Docker)' : ''}\n`);
for (const [i, [title, cmd, needsDocker]] of steps.entries()) {
  const label = `Bước ${i + 1}/${steps.length}: ${title}`;
  if (needsDocker && noDocker) {
    info(`${label}: bỏ qua (--no-docker)`);
    continue;
  }
  console.log(`\n=== ${label}`);
  if (!sh(cmd)) {
    bad(`${label} thất bại.`);
    info('Sửa theo thông báo ở trên (hoặc README mục 8 "Lỗi thường gặp"), rồi chạy lại lệnh cài đặt.');
    if (i === 4)
      info('Docker Desktop đã mở chưa? Có chương trình khác (XAMPP, MySQL) đang dùng cổng 3306 không?');
    process.exit(1);
  }
}

console.log('');
ok('Cài đặt xong.');
if (noDocker) {
  info('Còn phải tự chạy 4 file SQL bằng tài khoản root và đặt mật khẩu taskledger_app: xem README mục 3.');
}
info('Chạy hệ thống: npm run dev, rồi mở https://localhost:5173 (đủ 6 dòng OK là sẵn sàng).');
info('Không cần MetaMask: ví sinh trong trình duyệt lúc tạo khóa (README mục 4).');
