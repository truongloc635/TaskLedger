// Cài port AnchorRegistry bằng ethers: gọi contract AnchorRegistry trên chain Anvil (A GĐ3).
//
// Những việc file này tự lo, để lớp application chỉ thấy "đọc mốc", "ghi mốc":
//   1. Ví của server: khóa bí mật nằm trong file (mặc định server/keys/ledger-wallet.key, đã .gitignore),
//      chưa có thì tự sinh, giống khóa ký biên nhận. KHÔNG để trong MySQL: người nắm database mà có
//      ví này thì cũng chỉ thêm được mốc mới, không sửa được mốc cũ, nhưng vẫn nên tách riêng.
//   2. Tiền phí (gas): Anvil là chain thử, ví mới sinh có 0 ETH. Trên đúng Anvil (chainId 31337) thì
//      gọi anvil_setBalance nạp tiền giả cho ví. Chain thật thì không có lệnh này, phải nạp tay.
//   3. Triển khai contract ở lần neo đầu, ghi địa chỉ ra file (server/keys/ledger-deployment.json) để
//      lần sau dùng lại. Chain bị xóa trắng (docker compose down -v) thì địa chỉ cũ không còn code:
//      triển khai contract mới và báo trong log.
//   4. Đổi lỗi của ethers thành lỗi nghiệp vụ: không gọi được chain là UNAVAILABLE (503), contract
//      từ chối là CONFLICT (409). Phần nhiệm vụ không bị ảnh hưởng khi chain tắt.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { Contract, ContractFactory, Interface, JsonRpcProvider, Network, Wallet, parseEther } from 'ethers';
import { config } from '../../../platform/config.js';
import { AppError, ERROR_KIND, appError } from '../../../platform/errors.js';

// ABI + bytecode do `npm run build -w contracts` sinh ra. Đọc bằng require vì file JSON (cú pháp
// `import ... with { type: 'json' }` mới, ESLint của dự án chưa đọc được).
const artifact = createRequire(import.meta.url)('@taskledger/contracts/AnchorRegistry.json');
const contractInterface = new Interface(artifact.abi);

const ANVIL_CHAIN_ID = 31337;
const RPC_TIMEOUT_MS = 3000;
const MIN_BALANCE = parseEther('1'); // dưới mức này thì nạp lại (mỗi lần neo tốn rất ít)

let readyPromise = null; // { provider, wallet, contract, chainId, deployBlock } dùng chung mọi lời gọi

// ---------- Ví server ----------

function readOrCreateWalletKey(keyFile) {
  try {
    return readFileSync(keyFile, 'utf8').trim();
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const privateKey = Wallet.createRandom().privateKey;
  mkdirSync(path.dirname(keyFile), { recursive: true });
  try {
    // 'wx': chỉ ghi nếu chưa có file, hai tiến trình cùng sinh thì bên sau đọc lại khóa của bên trước.
    writeFileSync(keyFile, privateKey + '\n', { mode: 0o600, flag: 'wx' });
    return privateKey;
  } catch (error) {
    if (error.code === 'EEXIST') return readFileSync(keyFile, 'utf8').trim();
    throw error;
  }
}

// ---------- Kết nối chain ----------

/**
 * Hỏi chainId bằng một lời gọi JSON-RPC có hẹn giờ. Vì sao không để ethers tự hỏi: khi chain tắt,
 * JsonRpcProvider thử lại mãi và in log mỗi giây. Hỏi trước một lần, tắt thì báo lỗi ngay.
 */
async function fetchChainId(rpcUrl) {
  const response = await fetch(rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }),
    signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
  });
  const { result } = await response.json();
  return Number(BigInt(result));
}

function readDeploymentFile() {
  try {
    return JSON.parse(readFileSync(config.ledger.deploymentFile, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function fundWalletIfAnvil(provider, wallet, chainId) {
  if (chainId !== ANVIL_CHAIN_ID) return;
  const balance = await provider.getBalance(wallet.address);
  if (balance >= MIN_BALANCE) return;
  await provider.send('anvil_setBalance', [wallet.address, '0x' + parseEther('100').toString(16)]);
}

/** Dùng lại contract đã triển khai nếu còn trên chain, không thì triển khai mới. */
async function loadOrDeployContract(provider, wallet, chainId) {
  const deployment = readDeploymentFile();
  if (deployment && deployment.chainId === chainId) {
    const code = await provider.getCode(deployment.address);
    if (code !== '0x') {
      const contract = new Contract(deployment.address, artifact.abi, wallet);
      const anchorer = await contract.anchorer();
      if (anchorer.toLowerCase() !== wallet.address.toLowerCase()) {
        // Mất file ví: ví mới không được neo vào contract cũ. Không tự triển khai đè lên để khỏi "mất"
        // nhân chứng cũ một cách lặng lẽ; Quản trị viên phải quyết (xem server/src/ledger/README.md).
        throw appError(
          ERROR_KIND.CONFLICT,
          'LEDGER_WRONG_WALLET',
          'Ví server hiện tại không phải ví đã triển khai contract neo. Xem hướng dẫn trong server/src/ledger/README.md.',
        );
      }
      return { contract, deployBlock: deployment.deployBlock };
    }
    console.warn(
      `[ledger] Contract cũ ${deployment.address} không còn trên chain (chain đã bị xóa trắng). Triển khai contract mới; các mốc cũ không còn.`,
    );
  }

  const factory = new ContractFactory(artifact.abi, artifact.bytecode, wallet);
  const deployed = await factory.deploy();
  const deployReceipt = await deployed.deploymentTransaction().wait();
  const address = await deployed.getAddress();
  mkdirSync(path.dirname(config.ledger.deploymentFile), { recursive: true });
  writeFileSync(
    config.ledger.deploymentFile,
    JSON.stringify(
      { chainId, address, deployBlock: deployReceipt.blockNumber, deployedAt: new Date().toISOString() },
      null,
      2,
    ) + '\n',
  );
  console.log(`[ledger] Đã triển khai AnchorRegistry tại ${address} (block ${deployReceipt.blockNumber}).`);
  return { contract: new Contract(address, artifact.abi, wallet), deployBlock: deployReceipt.blockNumber };
}

async function connect() {
  const { rpcUrl, walletKeyFile } = config.ledger;
  const chainId = await fetchChainId(rpcUrl);
  // staticNetwork: đã biết chainId, ethers không hỏi lại mỗi lần gọi. pollingInterval 250 ms: Anvil đào
  // block ngay khi có giao dịch, đợi 4 giây (mặc định) cho mỗi lần neo là thừa.
  // cacheTimeout -1: tắt bộ nhớ đệm 250 ms của ethers. Có bộ đệm thì hai lần neo sát nhau (nút bấm
  // ngay sau job) đọc được CÙNG một nonce cũ và giao dịch sau bị chain từ chối.
  const provider = new JsonRpcProvider(rpcUrl, undefined, {
    staticNetwork: Network.from(chainId),
    pollingInterval: 250,
    cacheTimeout: -1,
  });
  const wallet = new Wallet(readOrCreateWalletKey(walletKeyFile), provider);
  await fundWalletIfAnvil(provider, wallet, chainId);
  const { contract, deployBlock } = await loadOrDeployContract(provider, wallet, chainId);
  return { provider, wallet, contract, chainId, deployBlock };
}

// Lỗi "không tới được chain": chain tắt, sai địa chỉ, quá giờ. Các lỗi khác (lỗi lập trình, nonce...)
// để nguyên cho errorHandler ghi log và trả 500, đừng che thành "chain tắt".
const NETWORK_ERROR_CODES = new Set(['NETWORK_ERROR', 'TIMEOUT', 'SERVER_ERROR', 'ECONNREFUSED']);
function isNetworkError(error) {
  return (
    NETWORK_ERROR_CODES.has(error.code) ||
    NETWORK_ERROR_CODES.has(error.cause?.code) ||
    error.name === 'TimeoutError' || // AbortSignal.timeout của fetchChainId
    (error instanceof TypeError && error.message === 'fetch failed')
  );
}

/**
 * Tên lỗi của contract (NotIncreasing, NotAnchorer...). Lỗi xảy ra lúc ước tính gas thì ethers không
 * tự giải mã custom error, nên giải mã dữ liệu revert bằng ABI.
 */
function revertReason(error) {
  if (error.revert?.name) return error.revert.name;
  try {
    const parsed = error.data && contractInterface.parseError(error.data);
    if (parsed) return `${parsed.name}(${parsed.args.join(', ')})`;
  } catch {
    // không giải mã được: dùng thông báo của ethers bên dưới
  }
  return error.shortMessage ?? 'không rõ lý do';
}

/**
 * Chạy một việc với chain, đổi lỗi ethers thành lỗi nghiệp vụ. Lỗi thì bỏ kết nối đã nhớ: lần sau kết
 * nối lại từ đầu (chain có thể vừa khởi động lại, hoặc bị xóa trắng).
 */
async function withChain(work) {
  if (!readyPromise) readyPromise = connect();
  try {
    return await work(await readyPromise);
  } catch (error) {
    if (error.code === 'CALL_EXCEPTION') {
      // Contract từ chối (revert): chain vẫn chạy tốt, kết nối giữ nguyên.
      throw appError(
        ERROR_KIND.CONFLICT,
        'LEDGER_REJECTED',
        `Contract từ chối giao dịch: ${revertReason(error)}.`,
      );
    }
    readyPromise = null;
    if (error instanceof AppError || !isNetworkError(error)) throw error;
    console.error('[ledger] Không gọi được chain:', error.shortMessage ?? error.message);
    throw appError(
      ERROR_KIND.UNAVAILABLE,
      'LEDGER_UNAVAILABLE',
      'Không kết nối được chain Anvil. Kiểm tra: docker compose up -d anvil.',
    );
  }
}

// ---------- Cài port ----------

const toAnchor = (index, fields) => ({
  index: Number(index),
  lastEventId: Number(fields.lastEventId),
  eventCount: Number(fields.eventCount),
  entryHash: fields.entryHash,
});

/** @type {import('../../application/port/ports.js').AnchorRegistry['getStatus']} */
export const getStatus = () =>
  withChain(async ({ provider, wallet, contract, chainId, deployBlock }) => ({
    rpcUrl: config.ledger.rpcUrl,
    chainId,
    contractAddress: await contract.getAddress(),
    walletAddress: wallet.address,
    deployBlock,
    blockNumber: await provider.getBlockNumber(),
    anchorCount: Number(await contract.anchorCount()),
    anchorIntervalMinutes: config.ledger.anchorIntervalMinutes,
  }));

export const readLatestAnchor = () =>
  withChain(async ({ contract }) => {
    const count = Number(await contract.anchorCount());
    if (count === 0) return null;
    return toAnchor(count - 1, await contract.anchorAt(count - 1));
  });

/** Mọi mốc, đọc từ event Anchored (có kèm txHash, block) kể từ block triển khai contract. */
export const readAnchors = () =>
  withChain(async ({ contract, deployBlock }) => {
    const logs = await contract.queryFilter(contract.filters.Anchored(), deployBlock);
    return logs.map(log => ({
      ...toAnchor(log.args.index, log.args),
      txHash: log.transactionHash,
      blockNumber: log.blockNumber,
    }));
  });

export const readBlockTimes = blockNumbers =>
  withChain(async ({ provider }) => {
    const blockTimes = new Map();
    for (const blockNumber of new Set(blockNumbers)) {
      const block = await provider.getBlock(blockNumber);
      if (block) blockTimes.set(blockNumber, new Date(block.timestamp * 1000).toISOString());
    }
    return blockTimes;
  });

export const submitAnchor = ({ lastEventId, eventCount, entryHash }) =>
  withChain(async ({ contract }) => {
    const transaction = await contract.anchor(lastEventId, eventCount, entryHash);
    const receipt = await transaction.wait();
    const anchoredEvent = receipt.logs
      .map(log => contract.interface.parseLog(log))
      .find(parsed => parsed?.name === 'Anchored');
    return {
      ...toAnchor(anchoredEvent.args.index, anchoredEvent.args),
      txHash: receipt.hash,
      blockNumber: receipt.blockNumber,
    };
  });

/** Chỉ cho test: quên kết nối đã nhớ (sau khi đổi file triển khai, ví...). */
export function resetConnectionForTest() {
  readyPromise = null;
}
