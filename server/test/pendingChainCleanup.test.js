// Test M04 GĐ7: job dọn nhiệm vụ PENDING_CHAIN quá 15 phút (xóa file trên đĩa trước, rồi xóa dòng).
// Chỉ cần MySQL, không cần blockchain.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { writeFile, access, mkdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import { pool, ping, query, withTransaction } from '../src/db/pool.js';
import { provider } from '../src/chain/provider.js';
import { config } from '../src/config.js';
import { insertTask, insertTaskMember } from '../src/db/tasks.js';
import { runPendingChainCleanup } from '../src/jobs/pendingChainCleanup.js';

const isDatabaseUp = await ping();
const skip = !isDatabaseUp && 'MySQL chưa chạy';
const RUN_ID = Date.now().toString(36);
let userCounter = 0;

after(async () => {
  if (isDatabaseUp) {
    await query('DELETE FROM tasks WHERE leader_id IN (SELECT id FROM users WHERE username LIKE ?)', [
      'm04p\\_%',
    ]);
    await query('DELETE FROM attachments WHERE owner_id IN (SELECT id FROM users WHERE username LIKE ?)', [
      'm04p\\_%',
    ]);
    await query('DELETE FROM users WHERE username LIKE ?', ['m04p\\_%']);
  }
  provider.destroy();
  await pool.end();
});

async function createUser(role) {
  const userId = randomUUID();
  await query(
    "INSERT INTO users (id, username, display_name, password_hash, must_change_password, totp_enabled, role, clearance) VALUES (?, ?, 'Người thử dọn dẹp', 'chua-dung-toi', FALSE, TRUE, ?, 3)",
    [userId, `m04p_${RUN_ID}${userCounter++}`, role],
  );
  return userId;
}

const fakeCiphertext = () => ({
  ct: randomBytes(40).toString('base64'),
  iv: randomBytes(12).toString('base64'),
});

/**
 * Nhiệm vụ PENDING_CHAIN tạo cách đây `minutesAgo` phút, có một thành viên và một file đính kèm thật
 * trên đĩa. Ghi thẳng database (như POST /tasks của M05 ghi) rồi lùi created_at để giả lập thời gian.
 */
async function createPendingTask({ minutesAgo, status = 'PENDING_CHAIN' }) {
  const leaderId = await createUser('LEADER');
  const staffId = await createUser('STAFF');
  const taskId = randomUUID();
  await withTransaction(async connection => {
    await insertTask(connection, {
      id: taskId,
      leaderId,
      submitterId: staffId,
      classification: 1,
      encTitle: fakeCiphertext(),
      encDescription: fakeCiphertext(),
      formHash: '0x' + randomBytes(32).toString('hex'),
      leaderKeyWrap: fakeCiphertext(),
      deadline: new Date(Date.now() + 24 * 3600 * 1000),
    });
    await insertTaskMember(connection, { taskId, userId: staffId, keyWrap: fakeCiphertext() });
  });
  await query('UPDATE tasks SET status = ?, created_at = UTC_TIMESTAMP(3) - INTERVAL ? MINUTE WHERE id = ?', [
    status,
    minutesAgo,
    taskId,
  ]);

  // File đính kèm của form giao: một file thật trong thư mục upload, tên ngẫu nhiên 32 byte hex.
  const storageKey = randomBytes(32).toString('hex');
  await mkdir(config.uploadDir, { recursive: true });
  const filePath = path.join(config.uploadDir, storageKey);
  await writeFile(filePath, randomBytes(64));
  await query(
    "INSERT INTO attachments (id, owner_id, task_id, purpose, storage_key, enc_meta, size_bytes, sha256) VALUES (?, ?, ?, 'TASK_FORM', ?, ?, 64, ?)",
    [randomUUID(), leaderId, taskId, storageKey, JSON.stringify(fakeCiphertext()), '0x' + '1'.repeat(64)],
  );
  return { taskId, filePath };
}

const taskExists = async taskId => (await query('SELECT id FROM tasks WHERE id = ?', [taskId])).length === 1;
const fileExists = filePath =>
  access(filePath).then(
    () => true,
    () => false,
  );

test(
  'PENDING_CHAIN quá 15 phút: xóa file trên đĩa, xóa nhiệm vụ, thành viên và file đính kèm theo',
  { skip },
  async () => {
    const { taskId, filePath } = await createPendingTask({ minutesAgo: 16 });

    const deletedCount = await runPendingChainCleanup();

    assert.ok(deletedCount >= 1);
    assert.equal(await taskExists(taskId), false);
    assert.equal(await fileExists(filePath), false, 'file trên đĩa phải bị xóa');
    const [{ memberCount }] = await query(
      'SELECT COUNT(*) AS memberCount FROM task_members WHERE task_id = ?',
      [taskId],
    );
    const [{ attachmentCount }] = await query(
      'SELECT COUNT(*) AS attachmentCount FROM attachments WHERE task_id = ?',
      [taskId],
    );
    assert.equal(memberCount, 0);
    assert.equal(attachmentCount, 0);
  },
);

test('chưa tới 15 phút thì giữ nguyên: Lãnh đạo có thể vẫn đang ký trên MetaMask', { skip }, async () => {
  const { taskId, filePath } = await createPendingTask({ minutesAgo: 10 });
  await runPendingChainCleanup();
  assert.equal(await taskExists(taskId), true);
  assert.equal(await fileExists(filePath), true);
});

test('nhiệm vụ đã được xác nhận (ASSIGNED) thì không bao giờ bị xóa, dù tạo đã lâu', { skip }, async () => {
  const { taskId, filePath } = await createPendingTask({ minutesAgo: 60 * 24, status: 'ASSIGNED' });
  await runPendingChainCleanup();
  assert.equal(await taskExists(taskId), true);
  assert.equal(await fileExists(filePath), true);
});

test('file trên đĩa đã mất từ trước (lần dọn trước xóa dở): vẫn xóa được nhiệm vụ', { skip }, async () => {
  const { taskId, filePath } = await createPendingTask({ minutesAgo: 20 });
  await unlink(filePath);

  await runPendingChainCleanup();
  assert.equal(await taskExists(taskId), false);
});
