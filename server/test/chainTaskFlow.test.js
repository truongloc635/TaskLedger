// Test M04: luồng nhiệm vụ thật qua blockchain (node Hardhat riêng của file test).
//   GĐ4 confirm-tx: API M05 lưu bản mã, trả tham số → ký giao dịch → confirm-tx → database đổi trạng thái.
//   GĐ5 listener: server tự đọc sự kiện từ node; chạy cùng confirm-tx thì trạng thái chỉ đổi một lần.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes, generateKeyPairSync } from 'node:crypto';
import request from 'supertest';
import { Contract, Wallet, parseEther, id as keccakOfText } from 'ethers';
import { testApp as app } from './helpers.js';
import { pool, ping, query } from '../src/db/pool.js';
import { provider } from '../src/chain/provider.js';
import { createSession } from '../src/auth/session.js';
import { syncMember } from '../src/chain/registrar.js';
import { createListener } from '../src/chain/listener.js';
import { reconcileWithChain } from '../src/chain/reconcile.js';
import { startTestChain } from './chainHelpers.js';

const isDatabaseUp = await ping();
const skip = !isDatabaseUp && 'MySQL chưa chạy';
const RUN_ID = Date.now().toString(36);
let userCounter = 0;
let testChain;
let leader, submitter, otherStaff, stranger, otherLeader;

before(async () => {
  if (!isDatabaseUp) return;
  testChain = await startTestChain();
  // Tài khoản Hardhat 6 đến 9: chưa thuộc người dùng mẫu nào (1 đến 5 là ví trong 04_seed_demo.sql).
  leader = await createChainUser({ role: 'LEADER', clearance: 3, walletIndex: 6 });
  submitter = await createChainUser({ role: 'STAFF', clearance: 3, walletIndex: 7 });
  otherStaff = await createChainUser({ role: 'STAFF', clearance: 3, walletIndex: 8 });
  stranger = await createChainUser({ role: 'STAFF', clearance: 3, walletIndex: 9 });
  otherLeader = await createChainUser({ role: 'LEADER', clearance: 3, walletIndex: 19 });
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
 * registrar ghi lên contract (syncMember). `ledger` là contract ký bằng ví đó, như ví trong trình duyệt.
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

// ---------- GĐ5: listener ----------

/** Listener bắt đầu nghe từ block hiện tại. Test gọi pollOnce() để chạy đúng một vòng, không chờ đồng hồ. */
const createTestListener = async () =>
  createListener({ startBlock: await testChain.provider.getBlockNumber() });

test(
  'người dùng đóng tab (không gọi confirm-tx): listener vẫn đưa database theo chain',
  { skip },
  async () => {
    const listener = await createTestListener();
    const { taskId, createTaskArgs } = await createTaskThroughApi();

    await signCreateTask(createTaskArgs); // ký xong, KHÔNG báo txHash về server
    await listener.pollOnce();
    const assignedTask = await readTask(taskId);
    assert.equal(assignedTask.status, 'ASSIGNED');

    const acceptTransaction = await submitter.ledger.accept(assignedTask.chain_task_id);
    await acceptTransaction.wait();
    await listener.pollOnce();
    assert.equal((await readTask(taskId)).status, 'IN_PROGRESS');
  },
);

test(
  'Nghiệm thu 2: confirm-tx và listener nhận cùng một sự kiện cùng lúc: trạng thái chỉ đổi một lần',
  { skip },
  async () => {
    const listener = await createTestListener();
    const { taskId, createTaskArgs } = await createTaskThroughApi();
    const createTxHash = await signCreateTask(createTaskArgs);

    // Hai đường chạy song song, như ngoài đời: trình duyệt báo về đúng lúc listener đọc được sự kiện.
    const [confirmResponse] = await Promise.all([
      confirmTx(leader, taskId, { txHash: createTxHash, action: 'Create' }),
      listener.pollOnce(),
    ]);

    assert.equal(confirmResponse.status, 200, JSON.stringify(confirmResponse.body));
    assert.equal((await readTask(taskId)).status, 'ASSIGNED');
    const [{ eventCount }] = await query(
      'SELECT COUNT(*) AS eventCount FROM chain_events WHERE tx_hash = ?',
      [createTxHash],
    );
    assert.equal(eventCount, 1, 'chỉ một biên nhận cho một giao dịch');

    // Thứ tự ngược lại: listener áp dụng trước, trình duyệt báo về sau thì nhận duplicate, không lỗi.
    const chainTaskId = (await readTask(taskId)).chain_task_id;
    const acceptTransaction = await submitter.ledger.accept(chainTaskId);
    await acceptTransaction.wait();
    await listener.pollOnce();
    const lateConfirm = await confirmTx(submitter, taskId, {
      txHash: acceptTransaction.hash,
      action: 'Accept',
    });
    assert.equal(lateConfirm.status, 200);
    assert.equal(lateConfirm.body.duplicate, true);
    assert.equal(lateConfirm.body.applied, false);
    assert.equal((await readTask(taskId)).status, 'IN_PROGRESS');
  },
);

test(
  'Lãnh đạo khác tự tạo nhiệm vụ trên chain với formHash đã lộ: listener không gắn vào nhiệm vụ thật',
  { skip },
  async () => {
    const listener = await createTestListener();
    const { taskId, createTaskArgs } = await createTaskThroughApi();

    // otherLeader dùng đúng formHash và đúng tham số, nhưng ký bằng ví của mình.
    const frontRunTransaction = await otherLeader.ledger.createTask(
      createTaskArgs.formHash,
      createTaskArgs.classification,
      createTaskArgs.members,
      createTaskArgs.submitter,
      createTaskArgs.deadline,
    );
    await frontRunTransaction.wait();
    await listener.pollOnce();

    assert.equal((await readTask(taskId)).status, 'PENDING_CHAIN');
    const [{ eventCount }] = await query(
      'SELECT COUNT(*) AS eventCount FROM chain_events WHERE task_id = ?',
      [taskId],
    );
    assert.equal(eventCount, 0);
  },
);

test(
  'sự kiện không có trong database bị bỏ qua, các sự kiện sau trong cùng vòng vẫn được áp dụng',
  { skip },
  async () => {
    const listener = await createTestListener();
    // Nhiệm vụ tạo thẳng trên chain, không qua server: database không có bản mã nào cho nó.
    const latestBlock = await testChain.provider.getBlock('latest');
    await (
      await leader.ledger.createTask(
        keccakOfText('nhiệm vụ ngoài hệ thống'),
        1,
        [submitter.wallet],
        submitter.wallet,
        latestBlock.timestamp + 3600,
      )
    ).wait();
    // Ngay sau đó là một nhiệm vụ thật.
    const { taskId, createTaskArgs } = await createTaskThroughApi();
    await signCreateTask(createTaskArgs);

    await listener.pollOnce(); // một vòng đọc cả hai sự kiện

    assert.equal((await readTask(taskId)).status, 'ASSIGNED');
  },
);

test(
  'pollOnce gọi chồng nhau thì vòng sau bỏ qua; block đã xử lý tiến lên sau mỗi vòng',
  { skip },
  async () => {
    const listener = await createTestListener();
    const startBlock = listener.lastProcessedBlock;
    const { createTaskArgs } = await createTaskThroughApi();
    await signCreateTask(createTaskArgs);

    await Promise.all([listener.pollOnce(), listener.pollOnce()]);
    assert.equal(listener.lastProcessedBlock, await testChain.provider.getBlockNumber());
    assert.ok(listener.lastProcessedBlock > startBlock);
  },
);

// ---------- GĐ6: reconcile lúc khởi động ----------
// Test gọi thẳng reconcileWithChain(): đó đúng là việc index.js làm mỗi lần server khởi động.

test(
  'Nghiệm thu 3: sửa tay status, rework_count, has_feedback trong MySQL: reconcile đưa về đúng chain',
  { skip },
  async () => {
    const { taskId } = await createInProgressTask();
    // Giả lập ai đó sửa tay database (UPDATE trực tiếp, không qua API nào).
    await query("UPDATE tasks SET status = 'COMPLETED', rework_count = 7, has_feedback = TRUE WHERE id = ?", [
      taskId,
    ]);

    const reconcileResult = await reconcileWithChain();

    assert.ok(reconcileResult.fixedTasks >= 1);
    const fixedTask = await readTask(taskId);
    assert.equal(fixedTask.status, 'IN_PROGRESS');
    assert.equal(fixedTask.rework_count, 0);
    assert.equal(fixedTask.has_feedback, 0);
    // Chạy lại lần nữa: không còn gì lệch thì không sửa gì (sửa đúng chỗ lệch, không ghi đè bừa).
    const secondRun = await reconcileWithChain();
    assert.equal(secondRun.fixedTasks, 0);
  },
);

test(
  'server tắt lúc người dùng ký (không confirm-tx, không listener): reconcile áp dụng sự kiện bỏ lỡ',
  { skip },
  async () => {
    const { taskId, createTaskArgs } = await createTaskThroughApi();
    await signCreateTask(createTaskArgs); // không ai báo về server

    const reconcileResult = await reconcileWithChain();

    assert.ok(reconcileResult.appliedEvents >= 1);
    assert.equal((await readTask(taskId)).status, 'ASSIGNED');
    assert.equal(reconcileResult.lastBlock, await testChain.provider.getBlockNumber());
  },
);

test(
  'database đổi vai trò mà chain chưa biết (node tắt lúc đó): reconcile setMember lại',
  { skip },
  async () => {
    // stranger bị vô hiệu hóa thẳng trong database, KHÔNG gọi syncMember: chain vẫn coi là Staff.
    await query("UPDATE users SET status = 'DISABLED' WHERE id = ?", [stranger.id]);
    assert.equal(await stranger.ledger.roleOf(stranger.wallet), 2n);

    const reconcileResult = await reconcileWithChain();

    assert.ok(reconcileResult.fixedMembers >= 1);
    assert.equal(await stranger.ledger.roleOf(stranger.wallet), 0n); // đã thu hồi trên chain
    await query("UPDATE users SET status = 'ACTIVE' WHERE id = ?", [stranger.id]);
    await syncMember(stranger.id);
  },
);

test(
  'M07 GĐ14: chain mới (bật lại npm run dev), ví trình duyệt đã liên kết: reconcile đăng ký lại và nạp gas',
  { skip },
  async () => {
    // Giống sau khi bật lại node: database có ví, chain chưa biết ví này và ví có 0 ETH.
    const browserWallet = Wallet.createRandom();
    const userId = randomUUID();
    await query(
      "INSERT INTO users (id, username, display_name, password_hash, must_change_password, totp_enabled, role, clearance, wallet_address) VALUES (?, ?, 'Người thử ví trình duyệt', 'chua-dung-toi', FALSE, TRUE, 'STAFF', 2, ?)",
      [userId, `m04c_${RUN_ID}${userCounter++}`, browserWallet.address.toLowerCase()],
    );
    assert.equal(await provider.getBalance(browserWallet.address), 0n);

    await reconcileWithChain();

    const ledgerReader = new Contract(testChain.address, testChain.abi, provider);
    assert.equal(await ledgerReader.roleOf(browserWallet.address), 2n); // Staff
    assert.equal(await provider.getBalance(browserWallet.address), parseEther('1'));
  },
);

test(
  'formHash trong database khác trên chain (node đã khởi động lại): reconcile KHÔNG ghi đè',
  { skip },
  async () => {
    const { taskId } = await createInProgressTask();
    // Giả lập chain mới: cùng số nhiệm vụ nhưng là nhiệm vụ khác (formHash khác).
    await query("UPDATE tasks SET form_hash = ?, status = 'SUBMITTED' WHERE id = ?", [
      keccakOfText('nhiệm vụ trên chain cũ'),
      taskId,
    ]);

    await reconcileWithChain();

    assert.equal((await readTask(taskId)).status, 'SUBMITTED', 'không được sửa theo một nhiệm vụ khác');
  },
);

// ---------- GĐ8: lịch sử blockchain ----------

const readChainHistory = (user, taskId) => api(user, 'get', `/tasks/${taskId}/chain-history`);

test(
  'chain-history: đủ sự kiện theo thứ tự, kèm ví, tên người, block, thời gian, txHash, dataHash',
  { skip },
  async () => {
    const { taskId, createTaskArgs } = await createTaskThroughApi();
    const createTxHash = await signCreateTask(createTaskArgs);
    const { chainTaskId } = (await confirmTx(leader, taskId, { txHash: createTxHash, action: 'Create' }))
      .body;
    const acceptTransaction = await submitter.ledger.accept(chainTaskId);
    await acceptTransaction.wait();
    // CỐ Ý không confirm-tx cho Accept: lịch sử đọc thẳng từ chain nên vẫn phải có sự kiện này.

    const response = await readChainHistory(submitter, taskId);

    assert.equal(response.status, 200);
    assert.deepEqual(
      response.body.items.map(item => [item.action, item.actorWallet, item.txHash]),
      [
        ['Create', leader.wallet, createTxHash],
        ['Accept', submitter.wallet, acceptTransaction.hash],
      ],
    );
    const [createItem, acceptItem] = response.body.items;
    assert.equal(createItem.actorName, 'Người thử confirm-tx');
    assert.equal(createItem.dataHash, createTaskArgs.formHash);
    assert.equal(acceptItem.dataHash, '0x' + '0'.repeat(64));
    assert.ok(acceptItem.block > createItem.block);
    assert.ok(!Number.isNaN(Date.parse(createItem.at)));
  },
);

test(
  'chain-history: nhiệm vụ chưa lên chain thì rỗng; người ngoài nhận 404 như GET /tasks/:id',
  { skip },
  async () => {
    const { taskId } = await createTaskThroughApi(); // PENDING_CHAIN, chưa ký

    const leaderResponse = await readChainHistory(leader, taskId);
    assert.equal(leaderResponse.status, 200);
    assert.deepEqual(leaderResponse.body.items, []);
    assert.equal((await readChainHistory(stranger, taskId)).status, 404);
  },
);

test(
  'chain-history: ví không còn thuộc tài khoản nào thì actorName = null nhưng vẫn hiện ví',
  { skip },
  async () => {
    const { taskId, createTaskArgs } = await createTaskThroughApi();
    await confirmTx(leader, taskId, { txHash: await signCreateTask(createTaskArgs), action: 'Create' });
    const leaderWallet = leader.wallet;
    await query('UPDATE users SET wallet_address = NULL WHERE id = ?', [leader.id]);
    try {
      const response = await readChainHistory(submitter, taskId);
      assert.equal(response.body.items[0].actorWallet, leaderWallet);
      assert.equal(response.body.items[0].actorName, null);
    } finally {
      await query('UPDATE users SET wallet_address = ? WHERE id = ?', [leaderWallet, leader.id]);
    }
  },
);
