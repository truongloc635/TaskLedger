// MetaMask và contract TaskLedger phía trình duyệt (M07-R05).
//
// Ba điều kiện trước mỗi lần ký:
//   1. Có MetaMask (window.ethereum).
//   2. Đang ở mạng Hardhat local, chainId 31337. Sai mạng thì xin MetaMask chuyển; chưa có mạng thì
//      xin thêm. Ký nhầm trên mạng khác là giao dịch đi vào một chain mà hệ thống không đọc.
//   3. Ví đang chọn trong MetaMask PHẢI là ví đã liên kết với tài khoản. Contract chỉ biết ví: ký bằng
//      ví khác thì contract từ chối (NotLeader, NotMember...) hoặc tệ hơn, ghi hành động dưới tên người khác.
import { BrowserProvider, Contract, Interface } from 'ethers';
import contractInfo from '@taskledger/shared/contract.json';

export const HARDHAT_CHAIN_ID = 31337;
const HARDHAT_CHAIN_ID_HEX = '0x7a69';
export const HARDHAT_RPC_URL = 'http://127.0.0.1:8545';

/** Lỗi có mã riêng để màn hình phân biệt; message luôn là tiếng Việt cho người dùng. */
export class ChainError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ChainError';
    this.code = code;
  }
}

/** Câu báo cho từng custom error của contract (bảng lỗi trong contracts/README.md). */
const CONTRACT_ERROR_MESSAGES = {
  NotRegistrar: 'Chỉ máy chủ hệ thống được đăng ký ví.',
  NotLeader: 'Bạn không phải Lãnh đạo của nhiệm vụ này, hoặc ví đã bị thu hồi.',
  NotSubmitter: 'Chỉ Người nộp của nhiệm vụ được làm việc này.',
  NotMember: 'Bạn không phải thành viên của nhiệm vụ này.',
  BadStatus: 'Nhiệm vụ đang ở trạng thái không cho phép thao tác này.',
  ClearanceTooLow: 'Cấp mật không đủ cho nhiệm vụ này.',
  BadMembers: 'Danh sách thành viên không hợp lệ (1 đến 10 Nhân viên, không trùng, có Người nộp).',
  BadDeadline: 'Hạn chót phải ở tương lai.',
  BadClearance: 'Cấp mật phải từ 1 đến 3.',
};

export const USER_REJECTED_MESSAGE = 'Bạn đã từ chối trong MetaMask. Không có gì thay đổi.';

const contractInterface = new Interface(contractInfo.abi);

/** Người dùng bấm "Từ chối" trong MetaMask: mã EIP-1193 là 4001, ethers v6 gói lại thành ACTION_REJECTED. */
export function isUserRejection(error) {
  return error?.code === 'ACTION_REJECTED' || error?.code === 4001 || error?.info?.error?.code === 4001;
}

/** Tìm dữ liệu revert (selector + tham số) nằm sâu bên trong các lớp lỗi của ethers và MetaMask. */
function findRevertData(error) {
  const candidates = [
    error?.data,
    error?.info?.error?.data,
    error?.error?.data,
    error?.info?.error?.data?.data,
  ];
  return candidates.find(
    candidate => typeof candidate === 'string' && candidate.startsWith('0x') && candidate.length >= 10,
  );
}

/** Đổi mọi lỗi khi ký hay gửi giao dịch thành câu tiếng Việt dễ hiểu (M07-R05). */
export function translateChainError(error) {
  if (error instanceof ChainError) return error.message;
  if (isUserRejection(error)) return USER_REJECTED_MESSAGE;
  const revertData = findRevertData(error);
  if (revertData) {
    try {
      const parsedError = contractInterface.parseError(revertData);
      if (parsedError && CONTRACT_ERROR_MESSAGES[parsedError.name])
        return CONTRACT_ERROR_MESSAGES[parsedError.name];
    } catch {
      // Không phải lỗi của contract này: rơi xuống câu chung.
    }
  }
  if (error?.code === 'INSUFFICIENT_FUNDS') return 'Ví không đủ ETH trả phí gas trên mạng thử nghiệm.';
  return 'Không gửi được giao dịch. Kiểm tra MetaMask và node Hardhat rồi thử lại.';
}

/** Có MetaMask không. Không có thì báo cách cài, không ném lỗi khó hiểu. */
function requireEthereum() {
  if (!globalThis.window?.ethereum) {
    throw new ChainError('NO_METAMASK', 'Chưa cài tiện ích MetaMask. Cài MetaMask rồi tải lại trang.');
  }
  return window.ethereum;
}

/** Đảm bảo MetaMask đang ở mạng Hardhat 31337; sai thì xin chuyển, chưa có thì xin thêm mạng. */
export async function ensureHardhatNetwork() {
  const ethereum = requireEthereum();
  const currentChainId = Number.parseInt(await ethereum.request({ method: 'eth_chainId' }), 16);
  if (currentChainId === HARDHAT_CHAIN_ID) return;
  try {
    await ethereum.request({
      method: 'wallet_switchEthereumChain',
      params: [{ chainId: HARDHAT_CHAIN_ID_HEX }],
    });
  } catch (switchError) {
    if (isUserRejection(switchError)) {
      throw new ChainError('WRONG_NETWORK', 'Hãy chuyển MetaMask sang mạng Hardhat Local (chain ID 31337).');
    }
    // 4902: MetaMask chưa biết mạng này, xin thêm vào.
    if (switchError?.code === 4902 || switchError?.data?.originalError?.code === 4902) {
      await ethereum.request({
        method: 'wallet_addEthereumChain',
        params: [
          {
            chainId: HARDHAT_CHAIN_ID_HEX,
            chainName: 'Hardhat Local',
            rpcUrls: [HARDHAT_RPC_URL],
            nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
          },
        ],
      });
      return;
    }
    throw switchError;
  }
}

/**
 * Signer của ví đang chọn trong MetaMask, sau khi đã kiểm mạng.
 * @param {string | null} expectedWallet ví đã liên kết; null khi đang liên kết ví lần đầu
 */
export async function getSigner(expectedWallet) {
  await ensureHardhatNetwork();
  const browserProvider = new BrowserProvider(requireEthereum());
  const signer = await browserProvider.getSigner(); // MetaMask hỏi quyền kết nối nếu chưa cấp
  const selectedWallet = (await signer.getAddress()).toLowerCase();
  if (expectedWallet && selectedWallet !== expectedWallet.toLowerCase()) {
    throw new ChainError(
      'WALLET_MISMATCH',
      `Ví đang chọn trong MetaMask (${selectedWallet.slice(0, 6)}…${selectedWallet.slice(-4)}) khác ví đã liên kết ` +
        `(${expectedWallet.slice(0, 6)}…${expectedWallet.slice(-4)}). Hãy chuyển đúng tài khoản trong MetaMask.`,
    );
  }
  return signer;
}

/** Contract TaskLedger gắn với signer để gửi giao dịch. Địa chỉ và ABI lấy từ shared/contract.json (M03). */
export const taskLedgerWithSigner = signer => new Contract(contractInfo.address, contractInfo.abi, signer);

export { contractInfo };
