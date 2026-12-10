// Test M04 GĐ3: verifyTx với giao dịch thật trên node Hardhat riêng. Tiêu chí nghiệm thu 1:
// giao dịch giả bị từ chối (actor khác người gọi, dataHash khác, contract khác, giao dịch thất bại).
// File này chỉ cần blockchain, không cần MySQL.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Contract, ZeroHash, id as keccakOfText } from 'ethers';
import { pool } from '../src/db/pool.js';
import { provider } from '../src/chain/provider.js';
import { setMemberOnChain } from '../src/chain/registrar.js';
import { verifyTx } from '../src/chain/verifier.js';
import { startTestChain } from './chainHelpers.js';

const ROLE_INDEX = { Leader: 1, Staff: 2 };
const FORM_HASH = keccakOfText('form giao mẫu cho verifyTx');
const SUBMISSION_HASH = keccakOfText('bài nộp mẫu cho verifyTx');

let testChain;
// Ba người dùng, mỗi người một tài khoản Hardhat, ký giao dịch như bấm xác nhận trên MetaMask.
let leaderLedger, submitterLedger;
let leaderAddress, submitterAddress, otherStaffAddress;

/** Contract TaskLedger của hệ thống, nhưng ký giao dịch bằng tài khoản Hardhat số `index`. */
async function ledgerSignedBy(index) {
  const signer = await testChain.signerAt(index);
  return {
    ledger: new Contract(testChain.address, testChain.abi, signer),
    address: (await signer.getAddress()).toLowerCase(),
  };
}

before(async () => {
  testChain = await startTestChain();
  ({ ledger: leaderLedger, address: leaderAddress } = await ledgerSignedBy(10));
  ({ ledger: submitterLedger, address: submitterAddress } = await ledgerSignedBy(11));
  ({ address: otherStaffAddress } = await ledgerSignedBy(12)); // chỉ cần địa chỉ: người này không tự ký giao dịch
  await setMemberOnChain(leaderAddress, ROLE_INDEX.Leader, 3);
  await setMemberOnChain(submitterAddress, ROLE_INDEX.Staff, 3);
  await setMemberOnChain(otherStaffAddress, ROLE_INDEX.Staff, 3);
});

after(async () => {
  await testChain?.stop();
  provider.destroy();
  await pool.end();
});

/** Lãnh đạo tạo nhiệm vụ trên chain, trả về txHash và số nhiệm vụ chain cấp. */
async function createTaskOnChain() {
  const latestBlock = await testChain.provider.getBlock('latest');
  const deadline = latestBlock.timestamp + 24 * 3600;
  const transaction = await leaderLedger.createTask(
    FORM_HASH,
    1,
    [submitterAddress, otherStaffAddress],
    submitterAddress,
    deadline,
  );
  const receipt = await transaction.wait();
  const createEvent = leaderLedger.interface.parseLog(receipt.logs[0]);
  return { txHash: transaction.hash, chainTaskId: Number(createEvent.args.taskId) };
}

/** Đợi verifyTx bị từ chối với đúng mã lỗi. */
async function expectRejected(verifyPromise, expectedCode) {
  await assert.rejects(verifyPromise, error => {
    assert.equal(error.code, expectedCode);
    return true;
  });
}

test('giao dịch Create hợp lệ: trả đủ taskId, action, actor, dataHash, block, at', async () => {
  const { txHash, chainTaskId } = await createTaskOnChain();

  const chainEvent = await verifyTx(txHash, {
    action: 'Create',
    actor: leaderAddress,
    taskId: null,
    dataHash: FORM_HASH,
  });

  assert.equal(chainEvent.txHash, txHash);
  assert.equal(chainEvent.taskId, chainTaskId);
  assert.equal(chainEvent.action, 'Create');
  assert.equal(chainEvent.actor, leaderAddress);
  assert.equal(chainEvent.dataHash, FORM_HASH);
  assert.equal(typeof chainEvent.block, 'number');
  const block = await testChain.provider.getBlock(chainEvent.block);
  assert.equal(chainEvent.at.getTime(), block.timestamp * 1000, 'at phải là giờ của block');
});

test('giao dịch Accept hợp lệ: dataHash = 0, kiểm đúng số nhiệm vụ', async () => {
  const { chainTaskId } = await createTaskOnChain();
  const transaction = await submitterLedger.accept(chainTaskId);

  const chainEvent = await verifyTx(transaction.hash, {
    action: 'Accept',
    actor: submitterAddress,
    taskId: chainTaskId,
    dataHash: ZeroHash,
  });
  assert.equal(chainEvent.action, 'Accept');
});

test('Nghiệm thu 1: actor khác người gọi (lấy giao dịch của đồng nghiệp) bị ACTOR_MISMATCH', async () => {
  const { chainTaskId } = await createTaskOnChain();
  const transaction = await submitterLedger.accept(chainTaskId);

  // otherStaff gửi txHash của submitter, khai là giao dịch của mình.
  await expectRejected(
    verifyTx(transaction.hash, {
      action: 'Accept',
      actor: otherStaffAddress,
      taskId: chainTaskId,
      dataHash: ZeroHash,
    }),
    'ACTOR_MISMATCH',
  );
});

test('Nghiệm thu 1: dataHash trên chain khác hash đã lưu bị HASH_MISMATCH', async () => {
  const { chainTaskId } = await createTaskOnChain();
  await (await submitterLedger.accept(chainTaskId)).wait();
  const transaction = await submitterLedger.submit(chainTaskId, SUBMISSION_HASH);
  const expectedBase = { action: 'Submit', actor: submitterAddress, taskId: chainTaskId };

  await expectRejected(
    verifyTx(transaction.hash, { ...expectedBase, dataHash: keccakOfText('bản server đang lưu') }),
    'HASH_MISMATCH',
  );
  // Danh sách hash chờ xác nhận: hash thật nằm trong danh sách thì qua.
  const chainEvent = await verifyTx(transaction.hash, {
    ...expectedBase,
    dataHash: [keccakOfText('phiên bản khác'), SUBMISSION_HASH],
  });
  assert.equal(chainEvent.dataHash, SUBMISSION_HASH);
});

test('Nghiệm thu 1: giao dịch gọi contract KHÁC (TaskEvent y hệt, khác địa chỉ) bị NO_TASK_EVENT', async () => {
  // Kẻ gian tự deploy một TaskLedger của riêng mình, tự đăng ký mình làm Lãnh đạo rồi tạo nhiệm vụ
  // với đúng formHash. Sự kiện phát ra giống hệt, chỉ khác địa chỉ contract.
  const fakeLedger = await testChain.deployAnotherTaskLedger();
  await (await fakeLedger.setMember(leaderAddress, ROLE_INDEX.Leader, 3)).wait();
  await (await fakeLedger.setMember(submitterAddress, ROLE_INDEX.Staff, 3)).wait();
  const leaderSigner = await testChain.signerAt(10);
  const latestBlock = await testChain.provider.getBlock('latest');
  const transaction = await fakeLedger
    .connect(leaderSigner)
    .createTask(FORM_HASH, 1, [submitterAddress], submitterAddress, latestBlock.timestamp + 3600);

  await expectRejected(
    verifyTx(transaction.hash, { action: 'Create', actor: leaderAddress, taskId: null, dataHash: FORM_HASH }),
    'NO_TASK_EVENT',
  );
});

test('giao dịch không gọi contract nào (chuyển ETH) bị NO_TASK_EVENT', async () => {
  const leaderSigner = await testChain.signerAt(10);
  const transaction = await leaderSigner.sendTransaction({ to: submitterAddress, value: 1n });
  await expectRejected(
    verifyTx(transaction.hash, { action: 'Accept', actor: leaderAddress, taskId: null, dataHash: null }),
    'NO_TASK_EVENT',
  );
});

test('Nghiệm thu 1: giao dịch thất bại (revert, status = 0) bị TX_FAILED', async () => {
  const { chainTaskId } = await createTaskOnChain();
  await (await submitterLedger.accept(chainTaskId)).wait();
  // Nhận lần hai thì contract revert BadStatus. Bình thường ethers ước lượng gas trước và báo lỗi
  // ngay, KHÔNG gửi. Đặt sẵn gasLimit để ép gửi: giao dịch vẫn vào block nhưng status = 0.
  // Node Hardhat đào ngay lúc gửi nên báo lỗi revert luôn, kèm mã giao dịch đã vào block trong
  // error.error.data.txHash. Trên mạng thật, MetaMask trả txHash và người dùng gửi về đúng như vậy.
  let failedTxHash;
  try {
    await submitterLedger.accept(chainTaskId, { gasLimit: 200_000 });
    assert.fail('giao dịch lẽ ra phải revert');
  } catch (sendError) {
    failedTxHash = sendError.error?.data?.txHash;
  }
  assert.match(failedTxHash, /^0x[0-9a-f]{64}$/);
  const failedReceipt = await testChain.provider.getTransactionReceipt(failedTxHash);
  assert.equal(failedReceipt.status, 0, 'giao dịch phải đã vào block với status = 0');

  await expectRejected(
    verifyTx(failedTxHash, {
      action: 'Accept',
      actor: submitterAddress,
      taskId: chainTaskId,
      dataHash: ZeroHash,
    }),
    'TX_FAILED',
  );
});

test('sai hành động hoặc sai nhiệm vụ: ACTION_MISMATCH, TASK_MISMATCH', async () => {
  const { chainTaskId } = await createTaskOnChain();
  const transaction = await submitterLedger.accept(chainTaskId);
  const expectedBase = { actor: submitterAddress, dataHash: ZeroHash };

  await expectRejected(
    verifyTx(transaction.hash, { ...expectedBase, action: 'Submit', taskId: chainTaskId }),
    'ACTION_MISMATCH',
  );
  await expectRejected(
    verifyTx(transaction.hash, { ...expectedBase, action: 'Accept', taskId: chainTaskId + 1000 }),
    'TASK_MISMATCH',
  );
});

test('mã giao dịch không tồn tại: chờ hết thời gian rồi TX_NOT_FOUND', async () => {
  const unknownTxHash = '0x' + randomBytes(32).toString('hex');
  // Rút thời gian chờ từ 10 giây xuống 0,5 giây cho test nhanh; cách xử lý y hệt.
  await expectRejected(
    verifyTx(unknownTxHash, { action: 'Accept', actor: submitterAddress }, { timeoutMs: 500 }),
    'TX_NOT_FOUND',
  );
});

test('mã giao dịch sai định dạng: 400 VALIDATION_ERROR, không hỏi node', async () => {
  for (const badTxHash of ['abc', '0x1234', null, `0x${'z'.repeat(64)}`]) {
    await assert.rejects(verifyTx(badTxHash, { action: 'Accept', actor: submitterAddress }), error => {
      assert.equal(error.status, 400);
      return true;
    });
  }
});
