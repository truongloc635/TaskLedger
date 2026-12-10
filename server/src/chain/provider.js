// Kết nối node blockchain và contract TaskLedger (M01 tạo, M04-R01 mở rộng).
//
// Ba đối tượng dùng chung cho cả server:
//   provider           kết nối JSON-RPC tới node (CHAIN_RPC_URL), chỉ để ĐỌC: block, receipt, sự kiện.
//   contract           contract TaskLedger gắn với provider, chỉ đọc (roleOf, tasks, queryFilter...).
//   registrarContract  cùng contract nhưng gắn với ví registrar (REGISTRAR_PRIVATE_KEY), dùng để GỬI
//                      giao dịch setMember. Chỉ registrar.js dùng đối tượng này.
//
// Vì sao tách contract đọc và contract ghi: phần lớn server chỉ đọc. Để khóa bí mật của registrar ở
// một chỗ duy nhất thì nhìn là biết đoạn code nào có quyền ký giao dịch.
//
// Các biến dùng `export let` chứ không phải `const`: test gọi useChainForTests() để trỏ sang một node
// Hardhat riêng vừa bật cho bài test. ES module cập nhật giá trị mới cho mọi nơi đã import
// (live binding), nên các file khác không phải sửa gì.
import { JsonRpcProvider, Contract, Wallet } from 'ethers';
import { config } from '../config.js';

export let provider = null;
export let contract = null;
export let registrarContract = null;
/** Block bắt đầu đọc sự kiện (block deploy contract). */
export let deployBlock = 0;

/**
 * Tạo provider và contract theo cấu hình.
 * @param {{ rpcUrl: string, address: string|null, abi: object[]|null, registrarKey?: string, deployBlock?: number }} chainOptions
 */
function connectChain(chainOptions) {
  // staticNetwork: báo trước đây là mạng cố định, ethers khỏi hỏi lại chainId ở mỗi lệnh gọi.
  // cacheTimeout: -1 tắt việc ethers nhớ kết quả các lệnh đọc giống nhau trong 250 ms. Để mặc định thì
  // hai giao dịch setMember gửi sát nhau nhận CÙNG một nonce đã nhớ, node từ chối giao dịch thứ hai
  // ("nonce has already been used"). Server cũng cần đọc receipt, sự kiện mới nhất chứ không phải bản cũ.
  provider = new JsonRpcProvider(chainOptions.rpcUrl, undefined, { staticNetwork: true, cacheTimeout: -1 });
  // Chưa deploy (chưa có contract.json) thì để null: server vẫn chạy được phần không cần chain,
  // trang kiểm tra cài đặt báo rõ dòng "contract" chưa OK.
  const hasContract = Boolean(chainOptions.address && chainOptions.abi);
  contract = hasContract ? new Contract(chainOptions.address, chainOptions.abi, provider) : null;
  registrarContract =
    hasContract && chainOptions.registrarKey
      ? new Contract(chainOptions.address, chainOptions.abi, new Wallet(chainOptions.registrarKey, provider))
      : null;
  deployBlock = chainOptions.deployBlock ?? 0;
}

connectChain(config.chain);

/**
 * CHỈ DÙNG TRONG TEST: trỏ server sang một node và contract khác (node Hardhat do test tự bật).
 * Đóng provider cũ trước để không còn kết nối treo làm test không thoát được.
 */
export function useChainForTests(chainOptions) {
  provider?.destroy();
  connectChain(chainOptions);
}

/** Trạng thái node và contract cho /api/v1/health và trang kiểm tra cài đặt (M01-R03). */
export async function chainStatus() {
  const address = contract ? await contract.getAddress() : null;
  try {
    const block = await provider.getBlockNumber();
    // getCode trả '0x' khi địa chỉ không có contract (node mới bật lại mà chưa deploy lại).
    const code = address ? await provider.getCode(address) : '0x';
    return { node: true, block, contract: code !== '0x', address };
  } catch {
    return { node: false, block: null, contract: false, address };
  }
}
