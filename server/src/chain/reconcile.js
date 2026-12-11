// Reconcile: đối soát database với blockchain lúc server khởi động (M04-R07).
//
// Blockchain là nguồn sự thật (BR-09). Database có thể lệch vì:
//   - server tắt đúng lúc người dùng ký giao dịch: không confirm-tx, không listener nào nhận;
//   - ai đó sửa tay database (lỗi vận hành, hoặc kẻ tấn công vào được MySQL);
//   - Quản trị viên đổi tài khoản đúng lúc node tắt: database đã đổi, chain chưa (GĐ1).
// Reconcile đưa database về đúng theo chain, và GHI LOG từng chỗ đã sửa để người vận hành biết đã có
// chuyện lệch (sửa im lặng thì không ai phát hiện ra database từng bị can thiệp).
//
// Ba bước:
//   1. Áp dụng mọi sự kiện chưa có trong chain_events, qua đúng đường kiểm của listener.
//   2. So trạng thái, số lần làm lại, cờ phản hồi của từng nhiệm vụ với chain; lệch thì ghi đè theo chain.
//   3. So vai trò, cấp mật của từng ví trên contract với database; lệch thì setMember lại.
//      M07 GĐ14: ví sinh trong trình duyệt nên chain local mới (bật lại npm run dev) thì ví có 0 ETH:
//      nạp lại gas luôn ở bước này (fundWalletForGas tự bỏ qua nếu không phải chain 31337 hay số dư đủ).
import { contract, deployBlock, provider } from './provider.js';
import { handleChainEvent, readTaskEvents } from './listener.js';
import { chainMembershipFor, setMemberOnChain, fundWalletForGas } from './registrar.js';
import { query } from '../db/pool.js';
import { listTasksOnChain, overwriteTaskChainState } from '../db/tasks.js';
import { listUsersWithWallet } from '../db/users.js';

/**
 * Thứ tự enum Status trong TaskLedger.sol, đổi sang tên trạng thái trong database. Status.None (số 0)
 * để null: nhiệm vụ chưa tồn tại trên chain thì formHash bằng 0, đã bị chặn ở bước so formHash.
 */
const DATABASE_STATUS_BY_CHAIN_STATUS = [
  null,
  'ASSIGNED',
  'IN_PROGRESS',
  'SUBMITTED',
  'COMPLETED',
  'CANCELLED',
];

/** Bước 1: sự kiện nào chưa có biên nhận trong chain_events thì áp dụng (theo thứ tự trên chain). */
async function applyMissedEvents(chainEvents) {
  const appliedRows = await query('SELECT tx_hash FROM chain_events');
  const appliedTxHashes = new Set(appliedRows.map(appliedRow => appliedRow.tx_hash.toLowerCase()));

  let appliedCount = 0;
  for (const chainEvent of chainEvents) {
    if (appliedTxHashes.has(chainEvent.txHash)) continue;
    const applyResult = await handleChainEvent(chainEvent);
    if (applyResult.applied) {
      appliedCount += 1;
      console.warn(`reconcile: áp dụng sự kiện bị bỏ lỡ ${chainEvent.action} nhiệm vụ #${chainEvent.taskId}`);
    }
  }
  return appliedCount;
}

/** Bước 2: ghi đè các cột lệch của từng nhiệm vụ theo đúng giá trị trên contract. */
async function fixDriftedTasks(chainEvents) {
  // Cờ "có phản hồi" không nằm trong struct Task của contract: suy ra từ việc có sự kiện Feedback.
  const chainTaskIdsWithFeedback = new Set(
    chainEvents.filter(chainEvent => chainEvent.action === 'Feedback').map(chainEvent => chainEvent.taskId),
  );

  let fixedCount = 0;
  for (const databaseTask of await listTasksOnChain()) {
    const chainTask = await contract.tasks(databaseTask.chain_task_id);
    // Cùng số nhiệm vụ nhưng formHash khác: đây KHÔNG phải cùng một nhiệm vụ. Thường do bật lại node
    // Hardhat (chain mới, cấp lại số từ 1) mà giữ nguyên MySQL. Ghi đè lúc này là sửa nhầm nhiệm vụ
    // khác, nên chỉ báo lỗi để người vận hành reset database (npm run db:reset), không tự sửa.
    if (chainTask.formHash.toLowerCase() !== databaseTask.form_hash.toLowerCase()) {
      console.error(
        `reconcile: nhiệm vụ ${databaseTask.id} (#${databaseTask.chain_task_id}) không khớp formHash trên chain, ` +
          'có thể node đã khởi động lại: bỏ qua, không sửa',
      );
      continue;
    }
    const chainState = {
      status: DATABASE_STATUS_BY_CHAIN_STATUS[Number(chainTask.status)],
      reworkCount: Number(chainTask.reworkCount),
      hasFeedback: chainTaskIdsWithFeedback.has(databaseTask.chain_task_id),
    };
    const databaseState = {
      status: databaseTask.status,
      reworkCount: Number(databaseTask.rework_count),
      hasFeedback: Boolean(databaseTask.has_feedback), // cột BOOLEAN của MySQL trả về 0/1
    };
    if (JSON.stringify(chainState) === JSON.stringify(databaseState)) continue;

    await overwriteTaskChainState(databaseTask.id, chainState);
    fixedCount += 1;
    console.warn(
      `reconcile: sửa nhiệm vụ ${databaseTask.id} (#${databaseTask.chain_task_id}) theo chain: ` +
        `${JSON.stringify(databaseState)} -> ${JSON.stringify(chainState)}`,
    );
  }
  return fixedCount;
}

/** Bước 3: vai trò, cấp mật trên contract phải đúng như database tính ra (chainMembershipFor). */
async function fixDriftedMembers() {
  let fixedCount = 0;
  for (const user of await listUsersWithWallet()) {
    const expected = chainMembershipFor(user);
    // Chỉ nạp cho người còn quyền trên chain: tài khoản bị thu hồi không cần gas.
    if (expected.roleIndex !== 0) await fundWalletForGas(user.wallet_address);
    const [chainRole, chainClearance] = await Promise.all([
      contract.roleOf(user.wallet_address),
      contract.clearanceOf(user.wallet_address),
    ]);
    if (Number(chainRole) === expected.roleIndex && Number(chainClearance) === expected.clearance) continue;

    await setMemberOnChain(user.wallet_address, expected.roleIndex, expected.clearance);
    fixedCount += 1;
    console.warn(
      `reconcile: đồng bộ lại ví ${user.wallet_address} (tài khoản ${user.id}): ` +
        `chain role=${chainRole} clearance=${chainClearance} -> role=${expected.roleIndex} clearance=${expected.clearance}`,
    );
  }
  return fixedCount;
}

/**
 * Chạy cả ba bước. Trả block cuối đã đọc để listener nghe tiếp từ block SAU đó, không sót, không trùng.
 * @returns {Promise<{ lastBlock: number, appliedEvents: number, fixedTasks: number, fixedMembers: number }>}
 */
export async function reconcileWithChain() {
  const lastBlock = await provider.getBlockNumber();
  // Đọc từ block deploy (M03 ghi trong contract.json): trước đó contract chưa tồn tại.
  const chainEvents = await readTaskEvents(deployBlock, lastBlock);

  const appliedEvents = await applyMissedEvents(chainEvents);
  const fixedTasks = await fixDriftedTasks(chainEvents);
  const fixedMembers = await fixDriftedMembers();
  return { lastBlock, appliedEvents, fixedTasks, fixedMembers };
}
