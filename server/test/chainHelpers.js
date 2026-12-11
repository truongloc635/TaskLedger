// Tiện ích cho test cần blockchain thật (gói M04): tự bật một node Hardhat RIÊNG cho file test,
// deploy contract TaskLedger mới tinh, rồi trỏ server sang node đó (useChainForTests).
//
// Vì sao không dùng node của `npm run dev` (cổng 8545):
//   - test không phụ thuộc việc người chạy đã bật node hay chưa;
//   - mỗi lần chạy là một chain sạch, không dính nhiệm vụ hay ví còn sót từ lần demo trước;
//   - không làm bẩn chain đang dùng để demo.
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { JsonRpcProvider, Wallet, ContractFactory } from 'ethers';
import { useChainForTests } from '../src/chain/provider.js';

const CONTRACTS_DIR = path.resolve(import.meta.dirname, '../../contracts');
const ARTIFACT_FILE = path.join(CONTRACTS_DIR, 'artifacts/contracts/TaskLedger.sol/TaskLedger.json');
// Khóa bí mật tài khoản số 0 của Hardhat. Khóa này CÔNG KHAI (in ra mỗi lần bật node, ai cũng biết),
// chỉ dùng cho chain thử nghiệm trong máy. Không bao giờ dùng trên mạng thật.
const HARDHAT_ACCOUNT_0_KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';

// Đường dẫn tới chương trình dòng lệnh của Hardhat. Chạy bằng chính node.exe đang chạy test
// (process.execPath), không qua npx: trên Windows npx là file .cmd, tắt tiến trình con dễ sót.
const hardhatCli = createRequire(path.join(CONTRACTS_DIR, 'package.json')).resolve(
  'hardhat/internal/cli/cli.js',
);

/** Biên dịch contract nếu chưa có artifacts (artifacts không commit, máy mới clone sẽ thiếu). */
function ensureCompiled() {
  if (existsSync(ARTIFACT_FILE)) return;
  const compileResult = spawnSync(process.execPath, [hardhatCli, 'compile'], {
    cwd: CONTRACTS_DIR,
    stdio: 'inherit',
  });
  if (compileResult.status !== 0)
    throw new Error('Không biên dịch được contract: chạy thử npm run compile -w contracts');
}

/** Chờ node in dòng "Started HTTP..." (đã sẵn sàng nhận lệnh), tối đa 30 giây. */
function waitForNodeReady(nodeProcess) {
  return new Promise((resolve, reject) => {
    // Giữ lại thông báo lỗi của node để nếu không bật được thì biết vì sao (ví dụ cổng đã bị chiếm).
    let errorOutput = '';
    nodeProcess.stderr.on('data', chunk => {
      errorOutput += chunk.toString();
    });
    const timeout = setTimeout(
      () => reject(new Error(`Node Hardhat không khởi động sau 30 giây. ${errorOutput}`)),
      30_000,
    );
    nodeProcess.stdout.on('data', chunk => {
      if (chunk.toString().includes('Started HTTP')) {
        clearTimeout(timeout);
        resolve();
      }
    });
    nodeProcess.on('exit', exitCode => {
      clearTimeout(timeout);
      reject(new Error(`Node Hardhat thoát sớm (mã ${exitCode}). ${errorOutput}`));
    });
  });
}

/**
 * Xin hệ điều hành một cổng TCP đang trống: mở server ở cổng 0 (hệ điều hành tự chọn cổng trống),
 * đọc số cổng rồi đóng lại ngay. Chọn cổng theo công thức (ví dụ 8600 + pid) thì hai file test có thể
 * ra trùng cổng, hoặc trùng cổng của node file trước chưa tắt hẳn: node mới không bật được.
 */
function findFreePort() {
  return new Promise((resolve, reject) => {
    const probeServer = createServer();
    probeServer.once('error', reject);
    probeServer.listen(0, '127.0.0.1', () => {
      const { port } = probeServer.address();
      probeServer.close(() => resolve(port));
    });
  });
}

/**
 * Bật node, deploy contract, trỏ server sang node này.
 * @returns {Promise<{ provider, address, abi, deployBlock, signerAt: (index: number) => Promise<object>, stop: () => Promise<void> }>}
 */
export async function startTestChain() {
  ensureCompiled();

  const port = await findFreePort();
  const nodeProcess = spawn(
    process.execPath,
    [hardhatCli, 'node', '--hostname', '127.0.0.1', '--port', String(port)],
    {
      cwd: CONTRACTS_DIR,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  await waitForNodeReady(nodeProcess);

  const rpcUrl = `http://127.0.0.1:${port}`;
  // cacheTimeout: -1 giống provider.js của server: không nhớ nonce cũ, để các giao dịch gửi sát nhau
  // bằng cùng một tài khoản không bị node từ chối.
  const testProvider = new JsonRpcProvider(rpcUrl, undefined, { staticNetwork: true, cacheTimeout: -1 });
  const { abi, bytecode } = JSON.parse(readFileSync(ARTIFACT_FILE, 'utf8'));

  // Deploy bằng tài khoản số 0, giống scripts/deploy.js: tài khoản này thành registrar.
  const deployer = new Wallet(HARDHAT_ACCOUNT_0_KEY, testProvider);
  const deployedContract = await new ContractFactory(abi, bytecode, deployer).deploy();
  const deployReceipt = await deployedContract.deploymentTransaction().wait();
  const address = await deployedContract.getAddress();
  const deployBlock = deployReceipt.blockNumber;

  useChainForTests({ rpcUrl, address, abi, registrarKey: HARDHAT_ACCOUNT_0_KEY, deployBlock });

  return {
    provider: testProvider,
    address,
    abi,
    deployBlock,
    // Node Hardhat mở khóa sẵn 20 tài khoản: getSigner(i) ký giao dịch bằng tài khoản thứ i,
    // giống người dùng bấm Ký trong hộp thoại ký của app.
    signerAt: index => testProvider.getSigner(index),
    // Deploy thêm một TaskLedger THỨ HAI (khác địa chỉ, registrar vẫn là tài khoản 0). Dùng để giả
    // lập kẻ gian tự deploy contract phát sự kiện TaskEvent y hệt (tiêu chí nghiệm thu 1).
    async deployAnotherTaskLedger() {
      const anotherContract = await new ContractFactory(abi, bytecode, deployer).deploy();
      await anotherContract.waitForDeployment();
      return anotherContract;
    },
    // Chờ node thoát HẲN rồi mới trả về, để cổng được nhả trước khi file test sau bật node của nó.
    async stop() {
      testProvider.destroy();
      if (nodeProcess.exitCode !== null) return;
      const exited = new Promise(resolve => nodeProcess.once('exit', resolve));
      nodeProcess.kill();
      await exited;
    },
  };
}
