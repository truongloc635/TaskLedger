// npm run doctor: kiểm tra máy đã đủ công cụ để chạy dự án chưa.
import net from 'node:net';
import { run, ok, bad, warn, info, IS_WIN } from './lib.mjs';

const plat = IS_WIN ? 'win' : process.platform === 'darwin' ? 'mac' : 'linux';
const HINT = {
  node: {
    win: 'winget install CoreyButler.NVMforWindows, rồi: nvm install 24 && nvm use 24',
    mac: 'brew install nvm, rồi: nvm install 24',
    linux: 'Cài nvm (github.com/nvm-sh/nvm), rồi: nvm install 24',
  },
  git: { win: 'winget install Git.Git', mac: 'xcode-select --install', linux: 'sudo apt install git' },
  docker: {
    win: 'winget install Docker.DockerDesktop (bật WSL2), mở Docker Desktop',
    mac: 'brew install --cask docker, mở Docker Desktop',
    linux: 'Cài Docker Engine theo docs.docker.com/engine/install, thêm user vào nhóm docker',
  },
  mkcert: {
    win: 'winget install FiloSottile.mkcert  (hoặc: choco install mkcert)',
    mac: 'brew install mkcert nss',
    linux: 'sudo apt install libnss3-tools mkcert  (hoặc tải từ github.com/FiloSottile/mkcert/releases)',
  },
};
let missing = 0;
const need = (name, cond, detail, hintKey) => {
  if (cond) return ok(`${name}: ${detail}`);
  missing++;
  bad(`${name}: ${detail}`);
  if (hintKey) info('Cài: ' + HINT[hintKey][plat]);
};

console.log('\nKiểm tra công cụ cho TaskLedger\n');

const major = Number(process.versions.node.split('.')[0]);
need('Node.js', major >= 24, `v${process.versions.node} (cần 24 LTS trở lên)`, 'node');

// Windows cần shell để chạy npm.cmd; truyền cả lệnh thành một chuỗi cố định (không có tham số
// ghép vào) để không bị cảnh báo DEP0190 của Node 24.
const npm = IS_WIN ? run('npm --version', [], { shell: true }) : run('npm', ['--version']);
need('npm', npm.ok && Number(npm.out.split('.')[0]) >= 10, npm.ok ? 'v' + npm.out : 'không tìm thấy', 'node');

const git = run('git', ['--version']);
need('Git', git.ok, git.ok ? git.out : 'không tìm thấy', 'git');

// --no-docker: người dùng tự cài MySQL 8, không bắt buộc Docker
const noDocker = process.argv.includes('--no-docker');
const docker = noDocker ? { ok: false } : run('docker', ['info', '--format', '{{.ServerVersion}}']);
if (noDocker) info('Docker: bỏ qua (--no-docker), cần MySQL 8.0.16 trở lên cài sẵn');
else if (docker.ok) ok('Docker: đang chạy, phiên bản ' + docker.out);
else if (run('docker', ['--version']).ok) {
  missing++;
  bad('Docker: đã cài nhưng chưa chạy. Mở Docker Desktop (Windows, macOS) hoặc: sudo systemctl start docker');
} else need('Docker', false, 'không tìm thấy (cần cho MySQL; nếu tự cài MySQL 8 thì bỏ qua)', 'docker');

const compose = run('docker', ['compose', 'version', '--short']);
if (docker.ok && !noDocker)
  need(
    'Docker Compose v2',
    compose.ok,
    compose.ok ? 'v' + compose.out : 'không tìm thấy lệnh "docker compose"',
    'docker',
  );

const mk = run('mkcert', ['-version']);
need('mkcert', mk.ok, mk.ok ? mk.out : 'không tìm thấy (cần để chạy HTTPS và WSS trên localhost)', 'mkcert');

const portFree = port =>
  new Promise(resolve => {
    const s = net
      .createServer()
      .once('error', () => resolve(false))
      .once('listening', () => s.close(() => resolve(true)));
    s.listen(port, '127.0.0.1');
  });
console.log('');
for (const [port, what] of [
  [3306, 'MySQL'],
  [8545, 'Hardhat'],
  [8443, 'server'],
  [5173, 'client'],
]) {
  if (await portFree(port)) ok(`Cổng ${port} (${what}) đang trống`);
  else
    warn(
      `Cổng ${port} (${what}) đang bị dùng. Nếu không phải TaskLedger đang chạy thì tắt chương trình đó${port === 3306 ? ' (thường là XAMPP hoặc MySQL cài sẵn)' : ''}.`,
    );
}

console.log(
  '\nCòn cần tự cài: tiện ích MetaMask trên Chrome hoặc Edge (metamask.io), VS Code (khuyến nghị).',
);
if (missing) {
  console.log(`\nThiếu ${missing} công cụ. Cài theo gợi ý trên rồi mở terminal mới và chạy lại.\n`);
  process.exit(1);
}
console.log('\nMáy đã đủ công cụ.\n');
