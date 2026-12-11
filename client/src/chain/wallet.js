// Ví blockchain và contract TaskLedger phía trình duyệt (M07-R05).
//
// M07 GĐ13: KHÔNG dùng MetaMask. Mỗi người có ví riêng (khóa secp256k1) sinh trong trình duyệt lúc tạo
// khóa (SC03), bọc chung với khóa mã hóa bằng mật khẩu khóa, chỉ mở được ở SC04. Trình duyệt tự ký
// giao dịch bằng khóa này rồi gửi thẳng tới node Hardhat. Người dùng vẫn phải bấm "Ký" trong hộp thoại
// (ConfirmTxModal) cho từng giao dịch: hành động trên chain vẫn là của chính họ (chống chối bỏ).
//
// Hai điều kiện trước mỗi lần ký:
//   1. Đã mở khóa ví (keyStore có khóa ví). Chưa mở thì không ký được: phải nhập mật khẩu khóa.
//   2. Địa chỉ của khóa ví PHẢI là ví đã liên kết với tài khoản. Contract chỉ biết ví: ký bằng ví khác
//      thì contract từ chối (NotLeader, NotMember...) hoặc tệ hơn, ghi hành động dưới tên người khác.
import { Contract, Interface, JsonRpcProvider, Wallet, hexlify } from 'ethers';
import { api } from '../api/client.js';
import { keyStore } from '../crypto/index.js';
import contractInfo from '@taskledger/shared/contract.json';

export const HARDHAT_CHAIN_ID = 31337;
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

export const USER_REJECTED_MESSAGE = 'Bạn đã từ chối ký. Không có gì thay đổi.';

const contractInterface = new Interface(contractInfo.abi);

/** Người dùng bấm "Từ chối" trong hộp thoại ký (chainAction ném ChainError mã REJECTED). */
export function isUserRejection(error) {
  return error?.code === 'REJECTED' || error?.code === 'ACTION_REJECTED';
}

/** Tìm dữ liệu revert (selector + tham số) nằm sâu bên trong các lớp lỗi của ethers và node. */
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
  if (error?.code === 'NETWORK_ERROR' || error?.code === 'SERVER_ERROR' || error?.code === 'TIMEOUT')
    return 'Không kết nối được node blockchain (127.0.0.1:8545). Kiểm tra npm run dev rồi thử lại.';
  return 'Không gửi được giao dịch. Kiểm tra node Hardhat rồi thử lại.';
}

/** Provider nối thẳng node Hardhat. staticNetwork: mạng cố định 31337, ethers khỏi hỏi lại mỗi lần. */
let chainProvider = null;
export function getChainProvider() {
  chainProvider ??= new JsonRpcProvider(HARDHAT_RPC_URL, HARDHAT_CHAIN_ID, { staticNetwork: true });
  return chainProvider;
}

/** Địa chỉ ví (chữ thường, như cột wallet_address của server) tính từ khóa ví 32 byte. */
export function walletAddressFromKey(walletPrivateKey) {
  return new Wallet(hexlify(walletPrivateKey)).address.toLowerCase();
}

/** Địa chỉ ví của người đang đăng nhập (đã mở khóa), hoặc null nếu chưa mở khóa ví. */
export function currentWalletAddress() {
  const walletPrivateKey = keyStore.getWalletPrivateKey();
  return walletPrivateKey ? walletAddressFromKey(walletPrivateKey) : null;
}

/**
 * Signer là ví trong bộ nhớ của tab, nối tới node Hardhat.
 * @param {string | null} expectedWallet ví đã liên kết; null khi đang liên kết ví lần đầu
 */
export async function getSigner(expectedWallet) {
  const walletPrivateKey = keyStore.getWalletPrivateKey();
  if (!walletPrivateKey) {
    throw new ChainError(
      'WALLET_LOCKED',
      'Chưa mở khóa ví. Tải lại trang và nhập mật khẩu khóa (ví nằm chung với khóa mã hóa).',
    );
  }
  const signer = new Wallet(hexlify(walletPrivateKey), getChainProvider());
  const signerAddress = signer.address.toLowerCase();
  if (expectedWallet && signerAddress !== expectedWallet.toLowerCase()) {
    throw new ChainError(
      'WALLET_MISMATCH',
      `Ví trong trình duyệt (${signerAddress.slice(0, 6)}…${signerAddress.slice(-4)}) khác ví đã liên kết ` +
        `(${expectedWallet.slice(0, 6)}…${expectedWallet.slice(-4)}). Liên hệ Quản trị viên để đổi ví.`,
    );
  }
  return signer;
}

/**
 * Liên kết ví trong trình duyệt với tài khoản (M04-R03): xin nonce, ký thông điệp bằng khóa ví, gửi lên.
 * Server kiểm chữ ký, ghi ví lên contract và nạp ETH thử làm gas (chain local).
 * Ký thông điệp không phải giao dịch: không tốn phí, không ghi gì lên chain.
 * @returns {Promise<{ wallet: string, gasFunded: boolean }>}
 */
export async function linkBrowserWallet({ apiClient = api } = {}) {
  const signer = await getSigner(null);
  const { data: nonceData } = await apiClient.get('/wallet/nonce');
  const signature = await signer.signMessage(nonceData.message);
  const { data } = await apiClient.post('/wallet/link', { address: signer.address, signature });
  return data;
}

/** Số dư ETH thử của ví (để Hồ sơ hiện, biết còn đủ trả gas không). */
export async function walletBalance(walletAddress) {
  return getChainProvider().getBalance(walletAddress);
}

/** Contract TaskLedger gắn với signer để gửi giao dịch. Địa chỉ và ABI lấy từ shared/contract.json (M03). */
export const taskLedgerWithSigner = signer => new Contract(contractInfo.address, contractInfo.abi, signer);

export { contractInfo };
