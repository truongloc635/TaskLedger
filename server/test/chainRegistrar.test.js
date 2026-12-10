// Test M04 GĐ1: syncMember ghi vai trò, cấp mật lên contract thật (node Hardhat riêng của test).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pool, ping, query } from '../src/db/pool.js';
import { provider, contract, useChainForTests } from '../src/chain/provider.js';
import { chainMembershipFor, syncMember } from '../src/chain/registrar.js';
import { integrations } from '../src/integrations/index.js';
import { startTestChain } from './chainHelpers.js';

const isDatabaseUp = await ping();
const skip = !isDatabaseUp && 'MySQL chưa chạy';
const RUN_ID = Date.now().toString(36);
let userCounter = 0;
let testChain;

// Số enum Role trên contract, viết tên cho dễ đọc.
const CHAIN_ROLE = { None: 0n, Leader: 1n, Staff: 2n };

before(async () => {
  if (isDatabaseUp) testChain = await startTestChain();
});

after(async () => {
  if (isDatabaseUp) await query('DELETE FROM users WHERE username LIKE ?', ['m04r\\_%']);
  await testChain?.stop();
  provider.destroy();
  await pool.end();
});

/**
 * Tạo tài khoản có ví là tài khoản Hardhat số `walletIndex`. Dùng số 10 trở đi: tài khoản 1 đến 5
 * đã là ví của người dùng mẫu (04_seed_demo.sql), mà mỗi ví chỉ thuộc một tài khoản (UNIQUE).
 */
async function createUserWithWallet({ role = 'STAFF', clearance = 2, status = 'ACTIVE', walletIndex } = {}) {
  const walletAddress =
    walletIndex === undefined
      ? null
      : (await (await testChain.signerAt(walletIndex)).getAddress()).toLowerCase();
  const user = { id: randomUUID(), wallet: walletAddress };
  await query(
    "INSERT INTO users (id, username, display_name, password_hash, must_change_password, totp_enabled, role, clearance, status, wallet_address) VALUES (?, ?, 'Người thử ví', 'chua-dung-toi', FALSE, TRUE, ?, ?, ?, ?)",
    [user.id, `m04r_${RUN_ID}${userCounter++}`, role, clearance, status, walletAddress],
  );
  return user;
}

const readChainMembership = async walletAddress => ({
  role: await contract.roleOf(walletAddress),
  clearance: await contract.clearanceOf(walletAddress),
});

test('chainMembershipFor: Lãnh đạo, Nhân viên giữ cấp mật; Quản trị viên và bị vô hiệu hóa thành None', () => {
  assert.deepEqual(chainMembershipFor({ role: 'LEADER', clearance: 3, status: 'ACTIVE' }), {
    roleIndex: 1,
    clearance: 3,
  });
  assert.deepEqual(chainMembershipFor({ role: 'STAFF', clearance: 1, status: 'ACTIVE' }), {
    roleIndex: 2,
    clearance: 1,
  });
  assert.deepEqual(chainMembershipFor({ role: 'ADMIN', clearance: null, status: 'ACTIVE' }), {
    roleIndex: 0,
    clearance: 0,
  });
  assert.deepEqual(chainMembershipFor({ role: 'STAFF', clearance: 2, status: 'DISABLED' }), {
    roleIndex: 0,
    clearance: 0,
  });
  // Bị khóa vì đoán sai mật khẩu KHÁC bị vô hiệu hóa: vẫn giữ quyền trên chain.
  assert.deepEqual(chainMembershipFor({ role: 'STAFF', clearance: 2, status: 'LOCKED' }), {
    roleIndex: 2,
    clearance: 2,
  });
});

test('syncMember ghi đúng vai trò và cấp mật của Lãnh đạo, Nhân viên lên contract', { skip }, async () => {
  const leader = await createUserWithWallet({ role: 'LEADER', clearance: 3, walletIndex: 10 });
  const staff = await createUserWithWallet({ role: 'STAFF', clearance: 2, walletIndex: 11 });

  const leaderResult = await syncMember(leader.id);
  assert.equal(leaderResult.synced, true);
  assert.match(leaderResult.txHash, /^0x[0-9a-f]{64}$/);
  await syncMember(staff.id);

  assert.deepEqual(await readChainMembership(leader.wallet), { role: CHAIN_ROLE.Leader, clearance: 3n });
  assert.deepEqual(await readChainMembership(staff.wallet), { role: CHAIN_ROLE.Staff, clearance: 2n });
});

test(
  'vô hiệu hóa trong database rồi syncMember: ví bị thu hồi trên contract (role None)',
  { skip },
  async () => {
    const staff = await createUserWithWallet({ role: 'STAFF', clearance: 3, walletIndex: 12 });
    await syncMember(staff.id);
    assert.equal(await contract.roleOf(staff.wallet), CHAIN_ROLE.Staff);

    await query("UPDATE users SET status = 'DISABLED' WHERE id = ?", [staff.id]);
    await integrations.syncMember(staff.id); // gọi qua integrations như admin.js
    assert.deepEqual(await readChainMembership(staff.wallet), { role: CHAIN_ROLE.None, clearance: 0n });
  },
);

test('Quản trị viên có ví cũng không có quyền gì trên contract', { skip }, async () => {
  const admin = await createUserWithWallet({ role: 'ADMIN', clearance: null, walletIndex: 13 });
  await syncMember(admin.id);
  assert.deepEqual(await readChainMembership(admin.wallet), { role: CHAIN_ROLE.None, clearance: 0n });
});

test('người chưa liên kết ví, hoặc không tồn tại: bỏ qua, không gửi giao dịch', { skip }, async () => {
  const userWithoutWallet = await createUserWithWallet({ role: 'STAFF', clearance: 1 });
  const blockBefore = await testChain.provider.getBlockNumber();

  assert.deepEqual(await syncMember(userWithoutWallet.id), { synced: false });
  assert.deepEqual(await syncMember(randomUUID()), { synced: false });
  assert.equal(await testChain.provider.getBlockNumber(), blockBefore, 'không được sinh block mới');
});

test('5 lần syncMember cùng lúc đều thành công nhờ xếp hàng (không trùng nonce)', { skip }, async () => {
  const users = [];
  for (let walletIndex = 14; walletIndex < 19; walletIndex++) {
    users.push(await createUserWithWallet({ role: 'STAFF', clearance: 1, walletIndex }));
  }

  const results = await Promise.all(users.map(user => syncMember(user.id)));

  assert.ok(results.every(result => result.synced));
  assert.equal(new Set(results.map(result => result.txHash)).size, 5, 'phải là 5 giao dịch khác nhau');
  for (const user of users) assert.equal(await contract.roleOf(user.wallet), CHAIN_ROLE.Staff);
});

// Để cuối file: test này trỏ server sang một node không tồn tại.
test(
  'node blockchain không trả lời: syncMember báo 503 CHAIN_UNAVAILABLE, không treo',
  { skip },
  async () => {
    const staff = await createUserWithWallet({ role: 'STAFF', clearance: 1, walletIndex: 19 });
    useChainForTests({
      rpcUrl: 'http://127.0.0.1:1', // cổng 1: chắc chắn không có node nào
      address: testChain.address,
      abi: testChain.abi,
      registrarKey: '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
    });

    await assert.rejects(
      syncMember(staff.id),
      error => error.status === 503 && error.code === 'CHAIN_UNAVAILABLE',
    );
  },
);
