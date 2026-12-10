// Test M04 GĐ4: POST /tasks/:id/confirm-tx đi trọn luồng thật ở mục 8:
//   API M05 lưu bản mã, trả tham số → ký giao dịch trên node Hardhat → confirm-tx → database đổi trạng thái.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes, generateKeyPairSync } from 'node:crypto';
import request from 'supertest';
import { Contract, id as keccakOfText } from 'ethers';
import { testApp as app } from './helpers.js';
import { pool, ping, query } from '../src/db/pool.js';
import { provider } from '../src/chain/provider.js';
import { createSession } from '../src/auth/session.js';
import { syncMember } from '../src/chain/registrar.js';
import { startTestChain } from './chainHelpers.js';

const isDatabaseUp = await ping();
const skip = !isDatabaseUp && 'MySQL chưa chạy';
const RUN_ID = Date.now().toString(36);
let userCounter = 0;
let testChain;
let leader, submitter, otherStaff, stranger;

before(async () => {
  if (!isDatabaseUp) return;
  testChain = await startTestChain();
  // Tài khoản Hardhat 6 đến 9: chưa thuộc người dùng mẫu nào (1 đến 5 là ví trong 04_seed_demo.sql).
  leader = await createChainUser({ role: 'LEADER', clearance: 3, walletIndex: 6 });
  submitter = await createChainUser({ role: 'STAFF', clearance: 3, walletIndex: 7 });
  otherStaff = await createChainUser({ role: 'STAFF', clearance: 3, walletIndex: 8 });
  stranger = await createChainUser({ role: 'STAFF', clearance: 3, walletIndex: 9 });
});

after(async () => {
  if (isDatabaseUp) {
    // Xóa nhiệm vụ trước (bảng con tự xóa theo ON DELETE CASCADE), rồi mới xóa tài khoản.
    await query('DELETE FROM tasks WHERE leader_id IN (SELECT id FROM users WHERE username LIKE ?)', [
      'm04c\\_%',
    ]);
    await query('DELETE FROM users WHERE username LIKE ?', ['m04c\\_%']);
  }
  await testChain?.stop();
  provider.destroy();
  await pool.end();
});

// ---------- Tạo dữ liệu thử ----------

/**
 * Tài khoản đã xong thiết lập, có khóa công khai, có ví là tài khoản Hardhat số walletIndex, đã được
 * registrar ghi lên contract (syncMember). `ledger` là contract ký bằng ví đó, như MetaMask.
 */
async function createChainUser({ role, clearance, walletIndex }) {
  const signer = await testChain.signerAt(walletIndex);
  const user = {
    id: randomUUID(),
    username: `m04c_${RUN_ID}${userCounter++}`,
    wallet: (await signer.getAddress()).toLowerCase(),
    ledger: new Contract(testChain.address, testChain.abi, signer),
  };
  await query(
    "INSERT INTO users (id, username, display_name, password_hash, must_change_password, totp_enabled, role, clearance, wallet_address, public_key) VALUES (?, ?, 'Người thử confirm-tx', 'chua-dung-toi', FALSE, TRUE, ?, ?, ?, ?)",
    [user.id, user.username, role, clearance, user.wallet, JSON.stringify(fakePublicKey())],
  );
  await syncMember(user.id);
  user.cookie = `tl_at=${(await createSession(user.id)).access}`;
  return user;
}

const base64OfLength = byteLength => randomBytes(byteLength).toString('base64');
const fakeCiphertext = (plainBytes = 40) => ({ ct: base64OfLength(plainBytes + 16), iv: base64OfLength(12) });
function fakePublicKey() {
  const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const { kty, crv, x, y } = publicKey.export({ format: 'jwk' });
  return { kty, crv, x, y };
}
const fakeKeyWrap = () => ({ ct: base64OfLength(48), iv: base64OfLength(12), ephPub: fakePublicKey() });

const api = (user, method, path) => request(app)[method](`/api/v1${path}`).set('Cookie', user.cookie);
const confirmTx = (user, taskId, body) => api(user, 'post', `/tasks/${taskId}/confirm-tx`).send(body);
const readTask = async taskId =>
  (
    await query('SELECT status, chain_task_id, rework_count, has_feedback FROM tasks WHERE id = ?', [taskId])
  )[0];

/** Lãnh đạo tạo nhiệm vụ qua API M05 (PENDING_CHAIN), nhận tham số createTask để ký. */
async function createTaskThroughApi() {
  const taskId = randomUUID();
  const response = await api(leader, 'post', '/tasks').send({
    id: taskId,
    classification: 1,
    encTitle: fakeCiphertext(),
    encDescription: fakeCiphertext(200),
    deadline: Math.floor(Date.now() / 1000) + 24 * 3600,
    submitterId: submitter.id,
    leaderKeyWrap: fakeKeyWrap(),
    members: [submitter, otherStaff].map(member => ({ userId: member.id, keyWrap: fakeKeyWrap() })),
  });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return { taskId, createTaskArgs: response.body.createTaskArgs };
}

/** Ký createTask bằng ví Lãnh đạo; trả txHash. Có thể ghi đè formHash để giả lập giao dịch sai. */
async function signCreateTask(createTaskArgs, { formHash = createTaskArgs.formHash } = {}) {
  const transaction = await leader.ledger.createTask(
    formHash,
    createTaskArgs.classification,
    createTaskArgs.members,
    createTaskArgs.submitter,
    createTaskArgs.deadline,
  );
  await transaction.wait();
  return transaction.hash;
}

/** Tạo nhiệm vụ, ký và xác nhận Create, ký và xác nhận Accept: nhiệm vụ ở IN_PROGRESS. */
async function createInProgressTask() {
  const { taskId, createTaskArgs } = await createTaskThroughApi();
  const createResponse = await confirmTx(leader, taskId, {
    txHash: await signCreateTask(createTaskArgs),
    action: 'Create',
  });
  const chainTaskId = createResponse.body.chainTaskId;
  const acceptTransaction = await submitter.ledger.accept(chainTaskId);
  await confirmTx(submitter, taskId, { txHash: acceptTransaction.hash, action: 'Accept' });
  return { taskId, chainTaskId };
}

// ---------- Test ----------

test(
  'đi trọn T1, T2, T3, T4, T6 qua confirm-tx: database đổi trạng thái đúng theo chain',
  { skip },
  async () => {
    const { taskId, createTaskArgs } = await createTaskThroughApi();

    // T1: trước khi xác nhận vẫn là PENDING_CHAIN dù giao dịch đã lên chain (BR-09: chỉ đổi qua confirm-tx
    // hoặc listener).
    const createTxHash = await signCreateTask(createTaskArgs);
    assert.equal((await readTask(taskId)).status, 'PENDING_CHAIN');
    const createResponse = await confirmTx(leader, taskId, { txHash: createTxHash, action: 'Create' });
    assert.equal(createResponse.status, 200, JSON.stringify(createResponse.body));
    assert.deepEqual(createResponse.body, {
      applied: true,
      status: 'ASSIGNED',
      duplicate: false,
      chainTaskId: 1,
    });
    assert.equal((await readTask(taskId)).chain_task_id, 1);

    // T2: Người nộp nhận việc.
    const acceptTransaction = await submitter.ledger.accept(1);
    const acceptResponse = await confirmTx(submitter, taskId, {
      txHash: acceptTransaction.hash,
      action: 'Accept',
    });
    assert.equal(acceptResponse.body.status, 'IN_PROGRESS');

    // T3: thành viên khác báo không làm được. reasonHash do API M05 tính, giao dịch ghi đúng hash đó.
    const feedbackResponse = await api(otherStaff, 'post', `/tasks/${taskId}/feedback`).send({
      encReason: fakeCiphertext(),
    });
    const feedbackTransaction = await otherStaff.ledger.reportCannotDo(1, feedbackResponse.body.reasonHash);
    const feedbackConfirm = await confirmTx(otherStaff, taskId, {
      txHash: feedbackTransaction.hash,
      action: 'Feedback',
    });
    assert.equal(feedbackConfirm.body.status, 'IN_PROGRESS'); // T3 không đổi trạng thái
    assert.equal((await readTask(taskId)).has_feedback, 1);

    // T4: nộp bài.
    const submissionResponse = await api(submitter, 'post', `/tasks/${taskId}/submissions`).send({
      encContent: { ...fakeCiphertext(300), ephPub: fakePublicKey() },
    });
    const submitTransaction = await submitter.ledger.submit(1, submissionResponse.body.submissionHash);
    const submitConfirm = await confirmTx(submitter, taskId, {
      txHash: submitTransaction.hash,
      action: 'Submit',
    });
    assert.equal(submitConfirm.body.status, 'SUBMITTED');

    // T6: Lãnh đạo lấy dấu vân tay chat rồi hoàn thành.
    const digestResponse = await api(leader, 'get', `/tasks/${taskId}/chat-digest`);
    const completeTransaction = await leader.ledger.complete(1, digestResponse.body.chatDigest);
    const completeConfirm = await confirmTx(leader, taskId, {
      txHash: completeTransaction.hash,
      action: 'Complete',
    });
    assert.equal(completeConfirm.body.status, 'COMPLETED');

    const chainEventRows = await query(
      'SELECT action FROM chain_events WHERE task_id = ? ORDER BY block_number',
      [taskId],
    );
    assert.deepEqual(
      chainEventRows.map(chainEventRow => chainEventRow.action),
      ['Create', 'Accept', 'Feedback', 'Submit', 'Complete'],
    );
  },
);

test('T5 làm lại rồi T7 hủy qua confirm-tx', { skip }, async () => {
  const { taskId, chainTaskId } = await createInProgressTask();
  const submissionResponse = await api(submitter, 'post', `/tasks/${taskId}/submissions`).send({
    encContent: { ...fakeCiphertext(300), ephPub: fakePublicKey() },
  });
  const submitTransaction = await submitter.ledger.submit(
    chainTaskId,
    submissionResponse.body.submissionHash,
  );
  await confirmTx(submitter, taskId, { txHash: submitTransaction.hash, action: 'Submit' });

  const reworkTransaction = await leader.ledger.requestRework(chainTaskId, keccakOfText('lý do làm lại'));
  const reworkConfirm = await confirmTx(leader, taskId, { txHash: reworkTransaction.hash, action: 'Rework' });
  assert.equal(reworkConfirm.body.status, 'IN_PROGRESS');
  assert.equal((await readTask(taskId)).rework_count, 1);

  const digestResponse = await api(leader, 'get', `/tasks/${taskId}/chat-digest`);
  const cancelTransaction = await leader.ledger.cancel(chainTaskId, digestResponse.body.chatDigest);
  const cancelConfirm = await confirmTx(leader, taskId, { txHash: cancelTransaction.hash, action: 'Cancel' });
  assert.equal(cancelConfirm.body.status, 'CANCELLED');
});

test('gửi lại cùng một txHash: lần hai trả duplicate, trạng thái chỉ đổi một lần', { skip }, async () => {
  const { taskId, createTaskArgs } = await createTaskThroughApi();
  const createTxHash = await signCreateTask(createTaskArgs);

  const firstResponse = await confirmTx(leader, taskId, { txHash: createTxHash, action: 'Create' });
  const secondResponse = await confirmTx(leader, taskId, { txHash: createTxHash, action: 'Create' });

  assert.equal(firstResponse.body.applied, true);
  assert.equal(secondResponse.status, 200);
  assert.equal(secondResponse.body.applied, false);
  assert.equal(secondResponse.body.duplicate, true);
  const [{ eventCount }] = await query('SELECT COUNT(*) AS eventCount FROM chain_events WHERE task_id = ?', [
    taskId,
  ]);
  assert.equal(eventCount, 1);
});

test(
  'Nghiệm thu 1 qua API: thành viên khác gửi txHash của Người nộp thì 422 ACTOR_MISMATCH',
  { skip },
  async () => {
    const { taskId, createTaskArgs } = await createTaskThroughApi();
    const createResponse = await confirmTx(leader, taskId, {
      txHash: await signCreateTask(createTaskArgs),
      action: 'Create',
    });
    const acceptTransaction = await submitter.ledger.accept(createResponse.body.chainTaskId);

    const response = await confirmTx(otherStaff, taskId, {
      txHash: acceptTransaction.hash,
      action: 'Accept',
    });
    assert.equal(response.status, 422);
    assert.equal(response.body.error.code, 'ACTOR_MISMATCH');
    assert.equal((await readTask(taskId)).status, 'ASSIGNED');
  },
);

test(
  'Nghiệm thu 1 qua API: ký createTask với formHash khác bản đã lưu thì 422, vẫn PENDING_CHAIN',
  { skip },
  async () => {
    const { taskId, createTaskArgs } = await createTaskThroughApi();
    const forgedTxHash = await signCreateTask(createTaskArgs, { formHash: keccakOfText('form đã bị sửa') });

    const response = await confirmTx(leader, taskId, { txHash: forgedTxHash, action: 'Create' });
    assert.equal(response.status, 422);
    assert.equal(response.body.error.code, 'HASH_MISMATCH');
    assert.equal((await readTask(taskId)).status, 'PENDING_CHAIN');
  },
);

test(
  'khai sai hành động, hoặc dùng giao dịch của nhiệm vụ khác: ACTION_MISMATCH, TASK_MISMATCH',
  { skip },
  async () => {
    const firstTask = await createInProgressTask();
    const secondTask = await createInProgressTask();
    const submissionResponse = await api(submitter, 'post', `/tasks/${firstTask.taskId}/submissions`).send({
      encContent: { ...fakeCiphertext(300), ephPub: fakePublicKey() },
    });
    const submitTransaction = await submitter.ledger.submit(
      firstTask.chainTaskId,
      submissionResponse.body.submissionHash,
    );

    const wrongActionResponse = await confirmTx(submitter, firstTask.taskId, {
      txHash: submitTransaction.hash,
      action: 'Accept',
    });
    assert.equal(wrongActionResponse.body.error.code, 'ACTION_MISMATCH');

    const wrongTaskResponse = await confirmTx(submitter, secondTask.taskId, {
      txHash: submitTransaction.hash,
      action: 'Submit',
    });
    assert.equal(wrongTaskResponse.status, 422);
    assert.equal(wrongTaskResponse.body.error.code, 'TASK_MISMATCH');
  },
);

test('người ngoài nhiệm vụ nhận 404; body sai định dạng nhận 400', { skip }, async () => {
  const { taskId, createTaskArgs } = await createTaskThroughApi();
  const createTxHash = await signCreateTask(createTaskArgs);

  assert.equal((await confirmTx(stranger, taskId, { txHash: createTxHash, action: 'Create' })).status, 404);
  for (const badBody of [
    { txHash: 'abc', action: 'Create' },
    { txHash: createTxHash, action: 'Steal' },
    { txHash: createTxHash, action: 'Create', dataHash: keccakOfText('tự khai hash') }, // không cho tự khai
  ]) {
    assert.equal((await confirmTx(leader, taskId, badBody)).status, 400);
  }
});
