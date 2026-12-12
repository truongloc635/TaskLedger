// Test M06 GĐ6 phía server: dữ liệu do thư viện mật mã trình duyệt (M06) sinh ra phải qua được đúng
// schema của M02 (PUT /me/keys) và M05 (POST /tasks, phản hồi, nộp bài), và server tính ra cùng hash.
// File fixture: shared/fixtures/cryptoFixture.json, sinh bằng client/scripts/generateCryptoFixture.mjs.
// Không cần MySQL.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { computeFormHash, computeReasonHash, computeSubmissionHash } from '@taskledger/shared';
import { putKeysSchema } from '../src/auth/schemas.js';
import { createTaskSchema, reasonSchema, submissionSchema } from '../src/tasks/schemas.js';
import { isValidActionSignature } from '../src/tasks/actionSignature.js';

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
    assertParses(putKeysSchema, {
      publicKey: user.publicKeyJwk,
      encPrivateKey: user.encPrivateKey,
      signingPublicKey: user.signingPublicKeyJwk,
    });
  }
});

test('nhiệm vụ do M06 mã hóa qua được schema POST /tasks của M05', () => {
  assertParses(createTaskSchema, { ...fixture.task.createTaskBody, signature: fixture.signatures.create });
});

test('lý do phản hồi và bài nộp do M06 mã hóa qua được schema của M05', () => {
  assertParses(reasonSchema, { encReason: fixture.reason.encReason, signature: fixture.signatures.feedback });
  assertParses(submissionSchema, {
    encContent: fixture.submission.encContent,
    signature: fixture.signatures.submit,
  });
});

test('server tính formHash, reasonHash trên bản mã M06 ra đúng giá trị trình duyệt tính', async () => {
  const body = fixture.task.createTaskBody;
  const serverFormHash = await computeFormHash({
    encTitle: body.encTitle,
    encDescription: body.encDescription,
    attachmentHashes: [],
    classification: body.classification,
    deadlineSeconds: body.deadline,
    memberIds: [fixture.member.userId],
    submitterId: fixture.member.userId,
  });
  assert.equal(serverFormHash, fixture.task.formHash);
  assert.equal(await computeReasonHash(fixture.reason.encReason), fixture.reason.reasonHash);
});

test('A GĐ6: chữ ký Web Crypto của trình duyệt được server kiểm đúng; tráo người ký hay dữ liệu là sai', async () => {
  const taskId = fixture.task.createTaskBody.id;
  const submissionHash = await computeSubmissionHash({
    taskId,
    version: 1,
    encContent: fixture.submission.encContent,
    attachmentHashes: [],
  });
  assert.equal(submissionHash, fixture.submission.submissionHash);
  const signedActions = [
    { user: fixture.leader, action: 'create', dataHash: fixture.task.formHash },
    { user: fixture.member, action: 'feedback', dataHash: fixture.reason.reasonHash },
    { user: fixture.member, action: 'submit', dataHash: submissionHash },
  ];
  for (const { user, action, dataHash } of signedActions) {
    const fields = { taskId, action, actorId: user.userId, dataHash, signature: fixture.signatures[action] };
    assert.equal(
      isValidActionSignature({ ...fields, signingPublicKey: user.signingPublicKeyJwk }),
      true,
      action,
    );
    // Cùng chữ ký nhưng server gán cho người khác (khóa khác, id khác): không khớp.
    const otherUser = user === fixture.leader ? fixture.member : fixture.leader;
    assert.equal(
      isValidActionSignature({
        ...fields,
        actorId: otherUser.userId,
        signingPublicKey: otherUser.signingPublicKeyJwk,
      }),
      false,
    );
    // Cùng người ký nhưng dữ liệu khác: không khớp.
    assert.equal(
      isValidActionSignature({
        ...fields,
        dataHash: '0x' + 'a'.repeat(64),
        signingPublicKey: user.signingPublicKeyJwk,
      }),
      false,
    );
  }
});
