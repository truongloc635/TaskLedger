// Test M06 GĐ6: nghiệm thu. Fixture dùng chung với M05, hiệu năng 50 tin, grep bộ nhớ lưu bền,
// và chạy toàn bộ qua cửa vào index.js (đúng cách M07, M10 sẽ dùng).
import { describe, test, expect } from 'vitest';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeFormHash, computeReasonHash } from '@taskledger/shared';
import {
  unlockPrivateKey,
  fingerprint,
  unwrapKey,
  taskKeyInfo,
  decryptText,
  decryptFromStaff,
  chatAad,
  newTaskKey,
  encryptText,
} from '../../src/crypto/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = JSON.parse(
  await readFile(path.resolve(here, '../../../shared/fixtures/cryptoFixture.json'), 'utf8'),
);

describe('fixture dùng chung với M05', () => {
  test('thành viên mở khóa bí mật, mở khóa nhiệm vụ, đọc đúng form giao, lý do, tin chat', async () => {
    const { member, task, reason, chat } = fixture;
    const memberPrivateKey = await unlockPrivateKey(member.encPrivateKey, fixture.passphrase);
    const ownWrap = task.createTaskBody.members.find(entry => entry.userId === member.userId).keyWrap;
    const taskKey = await unwrapKey(
      ownWrap,
      memberPrivateKey,
      taskKeyInfo(task.createTaskBody.id, member.userId),
    );

    expect(await decryptText(taskKey, task.createTaskBody.encTitle)).toBe(task.plainTitle);
    expect(await decryptText(taskKey, task.createTaskBody.encDescription)).toBe(task.plainDescription);
    expect(await decryptText(taskKey, reason.encReason)).toBe(reason.plainReason);
    const aad = chatAad(task.createTaskBody.id, chat.senderId, chat.ts, chat.nonce);
    expect(await decryptText(taskKey, chat.enc, aad)).toBe(chat.plainChat);
  });

  test('Lãnh đạo mở bản bọc của mình và đọc bài nộp', async () => {
    const { leader, task, submission } = fixture;
    const leaderPrivateKey = await unlockPrivateKey(leader.encPrivateKey, fixture.passphrase);
    const taskId = task.createTaskBody.id;
    await unwrapKey(task.createTaskBody.leaderKeyWrap, leaderPrivateKey, taskKeyInfo(taskId, leader.userId));
    expect(await decryptFromStaff(leaderPrivateKey, submission.encContent, taskId)).toEqual(
      submission.plainSubmission,
    );
  });

  test('formHash, reasonHash, dấu vân tay tính lại ra đúng giá trị trong fixture', async () => {
    const { task, member, reason, leader } = fixture;
    const body = task.createTaskBody;
    const recomputedFormHash = await computeFormHash({
      encTitle: body.encTitle,
      encDescription: body.encDescription,
      attachmentHashes: [],
      classification: body.classification,
      deadlineSeconds: body.deadline,
      memberWallets: [member.wallet],
      submitterWallet: member.wallet,
    });
    expect(recomputedFormHash).toBe(task.formHash);
    expect(await computeReasonHash(reason.encReason)).toBe(reason.reasonHash);
    expect(await fingerprint(leader.publicKeyJwk)).toBe(leader.fingerprint);
  });
});

describe('Nghiệm thu 4: hiệu năng', () => {
  test('giải mã 50 tin nhắn (có AAD) dưới 200 ms', async () => {
    const taskKey = await newTaskKey();
    const taskId = 'task-hieu-nang';
    const messages = await Promise.all(
      Array.from({ length: 50 }, async (_, index) => {
        const aad = chatAad(taskId, 'sender', 1767225600000 + index, `nonce-${index}`);
        return {
          aad,
          enc: await encryptText(taskKey, `Tin nhắn số ${index}: nội dung trao đổi công việc.`, aad),
        };
      }),
    );

    // Giải lần lượt từng tin, đúng như giao diện giải trang chat.history 50 tin.
    const startedAt = performance.now();
    for (const message of messages) await decryptText(taskKey, message.enc, message.aad);
    const elapsedMs = performance.now() - startedAt;

    expect(elapsedMs).toBeLessThan(200);
  });
});

describe('Nghiệm thu 5: không dùng bộ nhớ lưu bền của trình duyệt', () => {
  test('grep thư mục client/src/crypto không có tên ba loại bộ nhớ lưu bền', async () => {
    const cryptoDirectory = path.resolve(here, '../../src/crypto');
    // Ghép chuỗi để chính file test này cũng không chứa nguyên tên (khỏi tự bắt mình khi grep cả repo).
    const forbiddenNames = ['local' + 'Storage', 'session' + 'Storage', 'indexed' + 'DB'];

    const fileNames = await readdir(cryptoDirectory);
    expect(fileNames.length).toBeGreaterThan(5);
    for (const fileName of fileNames) {
      const fileContent = (await readFile(path.join(cryptoDirectory, fileName), 'utf8')).toLowerCase();
      for (const forbiddenName of forbiddenNames) {
        expect(fileContent.includes(forbiddenName.toLowerCase()), `${fileName} chứa ${forbiddenName}`).toBe(
          false,
        );
      }
    }
  });
});
