// Test M07 GĐ6: kiểm toàn vẹn (R10). Node giả trả giao dịch createTask và sự kiện; kiểm rằng sửa một
// byte bản mã ở server là phát hiện được.
import { describe, test, expect } from 'vitest';
import { Interface } from 'ethers';
import contractInfo from '@taskledger/shared/contract.json';
import { computeFormHash, computeReasonHash, computeSubmissionHash } from '@taskledger/shared';
import { verifyTaskForm, verifyReason, verifySubmission } from '../../src/chain/integrity.js';

const contractInterface = new Interface(contractInfo.abi);
const MEMBER_WALLETS = ['0x' + 'a'.repeat(40), '0x' + 'b'.repeat(40)];
const CREATE_TX = '0x' + '1'.repeat(64);
const SUBMIT_TX = '0x' + '2'.repeat(64);

const ciphertext = (ctText, ivText = 'AAAAAAAAAAAAAAAA') => ({ ct: btoa(ctText), iv: ivText });

async function buildScenario() {
  const task = {
    id: '0b7f6a4e-2c1d-4e8a-9f3b-5a6c7d8e9f01',
    chainTaskId: 7,
    encTitle: ciphertext('tieu-de-da-ma-hoa-16b'),
    encDescription: ciphertext('mo-ta-da-ma-hoa-16-byte'),
    attachments: [],
  };
  const formHash = await computeFormHash({
    encTitle: task.encTitle,
    encDescription: task.encDescription,
    attachmentHashes: [],
    classification: 2,
    deadlineSeconds: 1_900_000_000,
    memberWallets: MEMBER_WALLETS,
    submitterWallet: MEMBER_WALLETS[0],
  });
  // Node giả: input của giao dịch createTask đúng như Lãnh đạo đã ký
  const provider = {
    getTransaction: async () => ({
      data: contractInterface.encodeFunctionData('createTask', [
        formHash,
        2,
        MEMBER_WALLETS,
        MEMBER_WALLETS[0],
        1_900_000_000,
      ]),
    }),
  };
  const events = [{ action: 'Create', txHash: CREATE_TX, dataHash: formHash }];
  return { task, provider, events };
}

describe('verifyTaskForm (R10)', () => {
  test('bản mã nguyên vẹn: khớp hash trên chain', async () => {
    const { task, provider, events } = await buildScenario();
    expect((await verifyTaskForm(task, { provider, events })).ok).toBe(true);
  });

  test('server sửa mô tả (đổi bản mã): phát hiện không khớp', async () => {
    const { task, provider, events } = await buildScenario();
    const tamperedTask = { ...task, encDescription: ciphertext('mo-ta-DA-BI-SUA-16-byte') };
    const result = await verifyTaskForm(tamperedTask, { provider, events });
    expect(result.ok).toBe(false);
    expect(result.message).toContain('Đã bị thay đổi');
  });

  test('chưa có sự kiện Create trên chain: báo không xác minh được', async () => {
    const { task, provider } = await buildScenario();
    expect((await verifyTaskForm(task, { provider, events: [] })).ok).toBe(false);
  });
});

describe('verifyReason và verifySubmission (R10)', () => {
  test('lý do: hash có trong sự kiện Feedback thì khớp, bị sửa thì không', async () => {
    const encReason = ciphertext('ly-do-da-ma-hoa-16-byte');
    const events = [{ action: 'Feedback', dataHash: await computeReasonHash(encReason) }];
    expect((await verifyReason(encReason, events)).ok).toBe(true);
    expect((await verifyReason(ciphertext('ly-do-BI-SUA-roi-16byte'), events)).ok).toBe(false);
  });

  test('bài nộp: phải khớp dataHash của đúng giao dịch Submit', async () => {
    const submission = {
      version: 2,
      encContent: { ct: 'abc', iv: 'def', ephPub: { x: '1' } },
      txHash: SUBMIT_TX,
      attachments: [],
    };
    const submissionHash = await computeSubmissionHash({
      chainTaskId: 7,
      version: 2,
      encContent: submission.encContent,
      attachmentHashes: [],
    });
    const events = [{ action: 'Submit', txHash: SUBMIT_TX, dataHash: submissionHash }];
    expect((await verifySubmission(submission, 7, events)).ok).toBe(true);
    // Server đổi số phiên bản (đem bài v1 làm v2): hash khác
    expect((await verifySubmission({ ...submission, version: 1 }, 7, events)).ok).toBe(false);
  });
});
