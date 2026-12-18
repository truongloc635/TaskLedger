// Lệnh dòng lệnh cho mốc neo của chuỗi nhật ký (A GĐ7):
//   npm run anchor:export -w server [thư-mục]   ghi anchor-<thời điểm>.json (mặc định ANCHOR_DIR)
//   npm run anchor:verify -w server <file>      so một mốc neo cũ với database hiện tại
//
// Vì sao có lệnh, ngoài nút trên trang quản trị: để đặt lịch chạy tự động (Task Scheduler, cron) rồi
// chép file sang máy khác, không cần ai đăng nhập. Mã thoát 0 là khớp, 1 là không khớp hoặc lỗi:
// script giám sát dựa vào đó mà báo động.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { config } from '../src/platform/config.js';
import { chainAnchorSchema, auditService } from '../src/task/index.js';
// Mốc neo chỉ đọc nhật ký nhiệm vụ: đóng đúng kết nối tới schema của task khi xong.
import { pool } from '../src/task/infra/mysql/db.js';

async function exportAnchor(outputDir = config.anchorDir) {
  const anchor = await auditService.createChainAnchor();
  await mkdir(outputDir, { recursive: true });
  // Dấu ":" không được có trong tên file trên Windows.
  const outputFile = path.join(
    path.resolve(outputDir),
    `anchor-${anchor.issuedAt.replace(/[:.]/g, '-')}.json`,
  );
  await writeFile(outputFile, JSON.stringify(anchor, null, 2) + '\n', { flag: 'wx' });
  console.log(`Đã ghi mốc neo: ${outputFile}`);
  console.log(`  ${anchor.eventCount} dòng, dòng cuối #${anchor.lastEventId}, hash ${anchor.lastEntryHash}`);
  console.log('  Hãy chép file này sang nơi khác máy chủ (USB, máy khác).');
  return true;
}

async function verifyAnchorFile(anchorFile) {
  if (!anchorFile)
    throw new Error('Thiếu đường dẫn file. Ví dụ: npm run anchor:verify -w server anchors/anchor-....json');
  const anchor = chainAnchorSchema.parse(JSON.parse(await readFile(anchorFile, 'utf8')));
  const result = await auditService.verifyChainAnchor(anchor);
  console.log(`${result.ok ? 'KHỚP' : 'KHÔNG KHỚP'}: ${result.message}`);
  if (result.chain?.brokenAt)
    console.log(`  Chuỗi đứt ở dòng #${result.chain.brokenAt.id}: ${result.chain.brokenAt.reason}`);
  return result.ok;
}

const [command, argument] = process.argv.slice(2);
try {
  let isOk;
  if (command === 'export') isOk = await exportAnchor(argument);
  else if (command === 'verify') isOk = await verifyAnchorFile(argument);
  else throw new Error('Lệnh không hợp lệ. Dùng: anchor.js export [thư-mục] | anchor.js verify <file>');
  process.exitCode = isOk ? 0 : 1;
} catch (error) {
  console.error(`Lỗi: ${error.message}`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
