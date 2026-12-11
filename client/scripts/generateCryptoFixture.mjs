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
import { computeFormHash, computeReasonHash } from '@taskledger/shared';
import {
  generateUserKeys,
  unlockPrivateKey,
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
  const { publicKeyJwk, encPrivateKey } = await generateUserKeys(FIXTURE_PASSPHRASE);
  return { userId: randomUUID(), publicKeyJwk, encPrivateKey, fingerprint: await fingerprint(publicKeyJwk) };
}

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
// Ví giả cố định: formHash băm ví chứ không băm userId (mục 8).
const memberWallet = '0x90f79bf6eb2c4f870365e785982e1f101e93b906';
const formHash = await computeFormHash({
  encTitle: createTaskBody.encTitle,
  encDescription: createTaskBody.encDescription,
  attachmentHashes: [],
  classification: createTaskBody.classification,
  deadlineSeconds: createTaskBody.deadline,
  memberWallets: [memberWallet],
  submitterWallet: memberWallet,
});

const plainReason = 'Thiếu quyền vào kho số 3, cần Lãnh đạo cấp thêm.';
const encReason = await encryptText(taskKey, plainReason);

const plainSubmission = { text: 'Đã kiểm kê xong, thiếu 2 hồ sơ.', files: [] };
const encContent = await encryptForLeader(leader.publicKeyJwk, plainSubmission, taskId);

const chatTs = 1767225600000;
const chatNonce = newNonce();
const plainChat = 'Chào cả nhóm, mình bắt đầu từ kệ A nhé.';
const encChat = await encryptText(taskKey, plainChat, chatAad(taskId, member.userId, chatTs, chatNonce));

// Tự kiểm trước khi ghi: mật khẩu fixture mở được khóa của cả hai người.
await unlockPrivateKey(leader.encPrivateKey, FIXTURE_PASSPHRASE);
await unlockPrivateKey(member.encPrivateKey, FIXTURE_PASSPHRASE);

const fixture = {
  _comment: 'Sinh bởi client/scripts/generateCryptoFixture.mjs. CHỈ DÙNG CHO TEST.',
  passphrase: FIXTURE_PASSPHRASE,
  leader,
  member: { ...member, wallet: memberWallet },
  task: { createTaskBody, plainTitle, plainDescription, formHash },
  reason: { encReason, plainReason, reasonHash: await computeReasonHash(encReason) },
  submission: { encContent, plainSubmission },
  chat: { senderId: member.userId, ts: chatTs, nonce: chatNonce, enc: encChat, plainChat },
};

await mkdir(path.dirname(outputPath), { recursive: true });
await writeFile(outputPath, JSON.stringify(fixture, null, 2) + '\n');
console.log(`Đã ghi ${outputPath}`);
