// Test M06 GĐ6 phía server: dữ liệu do thư viện mật mã trình duyệt (M06) sinh ra phải qua được đúng
// schema của M02 (PUT /me/keys) và M05 (POST /tasks, phản hồi, nộp bài), và server tính ra cùng hash.
// File fixture: shared/fixtures/cryptoFixture.json, sinh bằng client/scripts/generateCryptoFixture.mjs.
// Không cần MySQL hay blockchain.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { computeFormHash, computeReasonHash } from '@taskledger/shared';
import { putKeysSchema } from '../src/auth/schemas.js';
import { createTaskSchema, reasonSchema, submissionSchema } from '../src/tasks/schemas.js';

const fixture = JSON.parse(
  await readFile(new URL('../../shared/fixtures/cryptoFixture.json', import.meta.url), 'utf8'),
);

/** parse của zod: lỗi thì in rõ trường nào sai, dễ sửa hơn một dòng "false". */
function assertParses(schema, value) {
  const parseResult = schema.safeParse(value);
  assert.ok(parseResult.success, JSON.stringify(parseResult.error?.issues));
}

test('khóa người dùng do M06 sinh qua được schema PUT /me/keys của M02', () => {
  for (const user of [fixture.leader, fixture.member]) {
    assertParses(putKeysSchema, { publicKey: user.publicKeyJwk, encPrivateKey: user.encPrivateKey });
  }
});

test('nhiệm vụ do M06 mã hóa qua được schema POST /tasks của M05', () => {
  assertParses(createTaskSchema, fixture.task.createTaskBody);
});

test('lý do phản hồi và bài nộp do M06 mã hóa qua được schema của M05', () => {
  assertParses(reasonSchema, { encReason: fixture.reason.encReason });
  assertParses(submissionSchema, { encContent: fixture.submission.encContent });
});

test('server tính formHash, reasonHash trên bản mã M06 ra đúng giá trị trình duyệt tính', async () => {
  const body = fixture.task.createTaskBody;
  const serverFormHash = await computeFormHash({
    encTitle: body.encTitle,
    encDescription: body.encDescription,
    attachmentHashes: [],
    classification: body.classification,
    deadlineSeconds: body.deadline,
    memberWallets: [fixture.member.wallet],
    submitterWallet: fixture.member.wallet,
  });
  assert.equal(serverFormHash, fixture.task.formHash);
  assert.equal(await computeReasonHash(fixture.reason.encReason), fixture.reason.reasonHash);
});
