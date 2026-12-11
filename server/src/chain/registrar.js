// Registrar: server đăng ký ví người dùng lên contract (M04-R02).
//
// Contract tự kiểm vai trò và cấp mật ở mọi hàm (M03), nhưng nó chỉ biết những gì registrar đã ghi
// qua setMember. Database và contract phải luôn khớp nhau:
//   - lệch theo hướng "chain rộng hơn database": người đã bị vô hiệu hóa vẫn ký được giao dịch,
//     tức là vẫn nộp bài, hủy nhiệm vụ được;
//   - lệch theo hướng ngược lại: người dùng hợp lệ bấm nút trên giao diện thì contract revert.
// Vì vậy mọi chỗ đổi vai trò, cấp mật, trạng thái hay ví đều gọi syncMember (qua integrations).
import { CHAIN_ROLES } from '@taskledger/shared';
import { parseEther } from 'ethers';
import { registrarContract, provider } from './provider.js';
import { findTaskMemberCandidate } from '../db/users.js';
import { httpError } from '../auth/index.js';

/**
 * Vai trò và cấp mật cần ghi lên chain cho một tài khoản trong database.
 * Quy tắc M04-R02: tài khoản bị vô hiệu hóa hoặc là Quản trị viên thì role = None.
 *   - Quản trị viên quản lý tài khoản, không giao hay làm nhiệm vụ, nên không có quyền gì trên chain.
 *   - Vô hiệu hóa = thu hồi: contract (M03-R06) chặn ví đó ở mọi hàm.
 * Tài khoản LOCKED (khóa vì đoán sai mật khẩu) vẫn giữ quyền trên chain: khóa đó là để chặn người
 * đoán mật khẩu đăng nhập, không phải quyết định thu hồi của Quản trị viên.
 */
export function chainMembershipFor(user) {
  if (user.status === 'DISABLED' || user.role === 'ADMIN') {
    return { roleIndex: CHAIN_ROLES.indexOf('None'), clearance: 0 };
  }
  const chainRoleName = user.role === 'LEADER' ? 'Leader' : 'Staff';
  return { roleIndex: CHAIN_ROLES.indexOf(chainRoleName), clearance: user.clearance };
}

// Mọi giao dịch của registrar xếp hàng chạy lần lượt. Mỗi giao dịch của một ví mang một số thứ tự
// (nonce) tăng dần. Gửi hai giao dịch cùng lúc thì cả hai có thể lấy cùng một nonce, và node từ chối
// một trong hai. Xếp hàng thì giao dịch sau chỉ gửi khi giao dịch trước đã vào block.
let registrarQueue = Promise.resolve();

function runInRegistrarQueue(work) {
  const queuedWork = registrarQueue.then(work);
  // Hàng đợi đi tiếp kể cả khi việc này lỗi, để một lỗi không làm kẹt mọi việc phía sau.
  registrarQueue = queuedWork.catch(() => {});
  return queuedWork;
}

/**
 * Ghi vai trò và cấp mật của một ví lên contract, chờ tới khi giao dịch vào block.
 * @returns {Promise<string>} txHash của giao dịch setMember.
 */
export function setMemberOnChain(walletAddress, roleIndex, clearance) {
  if (!registrarContract) {
    // Thiếu contract.json hoặc REGISTRAR_PRIVATE_KEY: báo rõ thay vì lỗi "null is not an object".
    throw httpError(503, 'CHAIN_UNAVAILABLE', 'Chưa kết nối được blockchain, vui lòng thử lại sau.');
  }
  return runInRegistrarQueue(async () => {
    const transaction = await registrarContract.setMember(walletAddress, roleIndex, clearance);
    // Chờ giao dịch vào block rồi mới báo xong: người dùng liên kết ví xong là ký giao dịch được ngay.
    await transaction.wait();
    return transaction.hash;
  });
}

/**
 * M04-R02: đọc vai trò, cấp mật, trạng thái, ví trong database rồi ghi lên contract.
 * Người chưa liên kết ví thì không có gì để ghi: bỏ qua. Lúc liên kết ví, /wallet/link gọi lại hàm này.
 * @returns {Promise<{ synced: boolean, txHash?: string }>}
 */
export async function syncMember(userId) {
  const user = await findTaskMemberCandidate(userId);
  if (!user || !user.wallet_address) return { synced: false };

  const { roleIndex, clearance } = chainMembershipFor(user);
  try {
    const txHash = await setMemberOnChain(user.wallet_address, roleIndex, clearance);
    return { synced: true, txHash };
  } catch (chainError) {
    if (chainError.status) throw chainError; // lỗi đã có mã (CHAIN_UNAVAILABLE) thì giữ nguyên
    // Node tắt, hết gas, contract revert... Không lộ chi tiết ra ngoài, chỉ ghi log phía server.
    console.error('syncMember: không ghi được lên blockchain', userId, chainError.shortMessage || chainError);
    throw httpError(503, 'CHAIN_UNAVAILABLE', 'Chưa ghi được lên blockchain, vui lòng thử lại sau.');
  }
}

// ---------------------------------------------------------------------------------------------------
// Nạp phí gas cho ví mới (M07 GĐ12, đi cùng việc bỏ MetaMask).
//
// Ví người dùng giờ sinh ngay trong trình duyệt nên số dư ban đầu là 0 ETH, chưa trả được phí gas để
// gửi giao dịch. Trên chain local, registrar (tài khoản Hardhat số 0, có sẵn 10000 ETH thử) chuyển cho
// ví đó một ít ETH lúc liên kết ví. Đây là ETH thử, không có giá trị thật.
// CHỈ chạy trên chain 31337: trên mạng thật, tự ý gửi tiền thật là sai; ở đó cần một dịch vụ trả gas
// hộ (paymaster, relayer). Đã ghi vào client/README.md phần lệch tài liệu.
export const LOCAL_CHAIN_ID = 31337n;
export const GAS_TOP_UP_AMOUNT = parseEther('1');
// Còn dưới mức này mới nạp: gọi lại nhiều lần (liên kết lại cùng ví) không nạp chồng.
export const GAS_MINIMUM_BALANCE = parseEther('0.5');

/**
 * @returns {Promise<{ funded: boolean, txHash?: string }>}
 */
export async function fundWalletForGas(walletAddress) {
  if (!registrarContract) return { funded: false };
  const { chainId } = await provider.getNetwork();
  if (chainId !== LOCAL_CHAIN_ID) return { funded: false };

  try {
    // Chạy trong cùng hàng đợi với setMember: cùng một ví registrar, phải gửi lần lượt để khỏi trùng nonce.
    return await runInRegistrarQueue(async () => {
      const currentBalance = await provider.getBalance(walletAddress);
      if (currentBalance >= GAS_MINIMUM_BALANCE) return { funded: false };
      const transaction = await registrarContract.runner.sendTransaction({
        to: walletAddress,
        value: GAS_TOP_UP_AMOUNT,
      });
      await transaction.wait();
      return { funded: true, txHash: transaction.hash };
    });
  } catch (chainError) {
    console.error(
      'fundWalletForGas: không nạp được gas',
      walletAddress,
      chainError.shortMessage || chainError,
    );
    throw httpError(503, 'CHAIN_UNAVAILABLE', 'Chưa ghi được lên blockchain, vui lòng thử lại sau.');
  }
}
