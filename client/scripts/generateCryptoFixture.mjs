// Sinh file fixture mật mã dùng chung giữa M06 (trình duyệt) và M05 (server).
// Chạy: node client/scripts/generateCryptoFixture.mjs   → ghi shared/fixtures/cryptoFixture.json
//
// Vì sao cần (rủi ro ghi trong M06 mục 8): định dạng khóa và bản mã ở trình duyệt mà lệch với server
// (JWK hay raw, Base64 hay Base64URL, ct dài bao nhiêu) thì hai bên vẫn pass test riêng của mình nhưng
// ghép lại không chạy. Fixture là MỘT bộ dữ liệu thật do thư viện M06 sinh ra:
//   - test client (fixture.test.js) mở lại được bằng mật khẩu khóa, ra đúng nội dung gốc;
//   - test server (cryptoFixture.test.js) cho qua đúng schema zod của M02, M05 và tính ra cùng hash.
// Fixture chỉ dùng để test: mật khẩu khóa ghi thẳng trong file, KHÔNG BAO GIỜ dùng cho tài khoản thật.
import { writeFile, mkdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeFormHash, computeReasonHash, computeSubmissionHash } from '@taskledger/shared';
import {
  generateUserKeys,
  unlockUserKeys,
  signTaskAction,
  fingerprint,
  newTaskKey,
  wrapKeyFor,
  taskKeyInfo,
  encryptText,
  encryptForLeader,
  chatAad,
  newNonce,
} from '../src/crypto/index.js';

const FIXTURE_PASSPHRASE = 'chi-dung-cho-test-fixture';
const outputPath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../shared/fixtures/cryptoFixture.json',
);

async function createFixtureUser() {
  const { publicKeyJwk, signingPublicKeyJwk, encPrivateKey } = await generateUserKeys(FIXTURE_PASSPHRASE);
  return {
    userId: randomUUID(),
    publicKeyJwk,
    signingPublicKeyJwk, // A GĐ6
    encPrivateKey,
    fingerprint: await fingerprint(publicKeyJwk),
  };
}

/** Khóa ký đã mở của một người trong fixture (không ghi vào file, chỉ dùng để ký). */
const openSigningKey = async user =>
  (await unlockUserKeys(user.encPrivateKey, FIXTURE_PASSPHRASE)).signingKey;

const leader = await createFixtureUser();
const member = await createFixtureUser();
const taskId = randomUUID();
const taskKey = await newTaskKey();

const plainTitle = 'Kiểm kê kho hồ sơ mật quý IV';
const plainDescription = 'Đối chiếu danh mục, ghi lại hồ sơ thiếu. Hoàn thành trước thứ Sáu.';
const createTaskBody = {
  id: taskId,
  classification: 2,
  encTitle: await encryptText(taskKey, plainTitle),
  encDescription: await encryptText(taskKey, plainDescription),
  deadline: 1893456000, // 2030-01-01, giây
  submitterId: member.userId,
  leaderKeyWrap: await wrapKeyFor(taskKey, leader.publicKeyJwk, taskKeyInfo(taskId, leader.userId)),
  members: [
    {
      userId: member.userId,
      keyWrap: await wrapKeyFor(taskKey, member.publicKeyJwk, taskKeyInfo(taskId, member.userId)),
    },
  ],
  attachmentIds: [],
};
// Công thức formHash v2 (bản tập trung) băm id tài khoản của thành viên và Người nộp.
const formHash = await computeFormHash({
  encTitle: createTaskBody.encTitle,
  encDescription: createTaskBody.encDescription,
  attachmentHashes: [],
  classification: createTaskBody.classification,
  deadlineSeconds: createTaskBody.deadline,
  memberIds: [member.userId],
  submitterId: member.userId,
});

const plainReason = 'Thiếu quyền vào kho số 3, cần Lãnh đạo cấp thêm.';
const encReason = await encryptText(taskKey, plainReason);

const plainSubmission = { text: 'Đã kiểm kê xong, thiếu 2 hồ sơ.', files: [] };
const encContent = await encryptForLeader(leader.publicKeyJwk, plainSubmission, taskId);

const chatTs = 1767225600000;
const chatNonce = newNonce();
const plainChat = 'Chào cả nhóm, mình bắt đầu từ kệ A nhé.';
const encChat = await encryptText(taskKey, plainChat, chatAad(taskId, member.userId, chatTs, chatNonce));

// A GĐ6: chữ ký THẬT do Web Crypto tạo, để server kiểm chéo bằng node:crypto (cryptoFixture.test.js).
// signedAt là lúc sinh fixture, nên server thật sẽ coi là quá hạn: test chỉ kiểm phần mật mã.
const reasonHash = await computeReasonHash(encReason);
const submissionHash = await computeSubmissionHash({ taskId, version: 1, encContent, attachmentHashes: [] });
const leaderSigningKey = await openSigningKey(leader);
const memberSigningKey = await openSigningKey(member);
const signatures = {
  create: await signTaskAction(leaderSigningKey, {
    taskId,
    action: 'create',
    actorId: leader.userId,
    dataHash: formHash,
  }),
  feedback: await signTaskAction(memberSigningKey, {
    taskId,
    action: 'feedback',
    actorId: member.userId,
    dataHash: reasonHash,
  }),
  submit: await signTaskAction(memberSigningKey, {
    taskId,
    action: 'submit',
    actorId: member.userId,
    dataHash: submissionHash,
  }),
};

const fixture = {
  _comment: 'Sinh bởi client/scripts/generateCryptoFixture.mjs. CHỈ DÙNG CHO TEST.',
  passphrase: FIXTURE_PASSPHRASE,
  leader,
  member,
  task: { createTaskBody, plainTitle, plainDescription, formHash },
  reason: { encReason, plainReason, reasonHash },
  submission: { encContent, plainSubmission, submissionHash },
  signatures,
  chat: { senderId: member.userId, ts: chatTs, nonce: chatNonce, enc: encChat, plainChat },
};

await mkdir(path.dirname(outputPath), { recursive: true });
await writeFile(outputPath, JSON.stringify(fixture, null, 2) + '\n');
console.log(`Đã ghi ${outputPath}`);
