// Test kiểm toàn vẹn bản tập trung (tasks/integrity.js): trình duyệt tự tính lại hash rồi so với nhật ký.
// Kịch bản chính: kẻ có quyền UPDATE bảng tasks sửa bản mã, nhưng không sửa được task_events (chỉ
// INSERT/SELECT) thì hash tự tính sẽ lệch với dòng nhật ký, giao diện phải báo "Đã bị thay đổi".
import { describe, test, expect, vi } from 'vitest';
import { computeFormHash, computeReasonHash, computeSubmissionHash } from '@taskledger/shared';

// Không có file đính kèm nên không cần tải gì; api chỉ bị gọi nếu có file, giả để chắc không gọi mạng.
vi.mock('../../src/api/client.js', () => ({ api: { get: vi.fn() } }));
const { verifyTaskForm, verifyReason, verifySubmission } = await import('../../src/tasks/integrity.js');

const TASK = {
  id: '44444444-4444-4444-8444-444444444444',
  encTitle: { ct: 'tieu-de-ma-hoa', iv: 'iv1' },
  encDescription: { ct: 'mo-ta-ma-hoa', iv: 'iv2' },
  attachments: [],
  classification: 2,
  deadline: new Date(1_900_000_000 * 1000).toISOString(),
  memberIds: ['22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333'],
  submitterId: '22222222-2222-4222-8222-222222222222',
};

async function honestFormHash(task) {
  return computeFormHash({
    encTitle: task.encTitle,
    encDescription: task.encDescription,
    attachmentHashes: [],
    classification: task.classification,
    deadlineSeconds: 1_900_000_000,
    memberIds: task.memberIds,
    submitterId: task.submitterId,
  });
}

describe('verifyTaskForm', () => {
  test('bản mã đúng như lúc giao: khớp nhật ký', async () => {
    const history = [{ action: 'create', dataHash: await honestFormHash(TASK) }];
    expect((await verifyTaskForm(TASK, history)).ok).toBe(true);
  });

  test('ai đó sửa enc_title trong database: báo đã bị thay đổi', async () => {
    const history = [{ action: 'create', dataHash: await honestFormHash(TASK) }];
    const tamperedTask = { ...TASK, encTitle: { ct: 'tieu-de-khac', iv: 'iv1' } };
    const result = await verifyTaskForm(tamperedTask, history);
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/thay đổi/);
  });

  test('ai đó đổi Người nộp trong database: cũng bị phát hiện', async () => {
    const history = [{ action: 'create', dataHash: await honestFormHash(TASK) }];
    const tamperedTask = { ...TASK, submitterId: TASK.memberIds[1] };
    expect((await verifyTaskForm(tamperedTask, history)).ok).toBe(false);
  });

  test('nhật ký không có dòng giao: báo rõ, không coi là khớp', async () => {
    const result = await verifyTaskForm(TASK, []);
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/Không thấy/);
  });
});

describe('verifyReason và verifySubmission', () => {
  test('lý do: hash có trong dòng feedback thì khớp, bản mã khác thì không', async () => {
    const encReason = { ct: 'ly-do', iv: 'iv3' };
    const history = [{ action: 'feedback', dataHash: await computeReasonHash(encReason) }];
    expect((await verifyReason(encReason, history)).ok).toBe(true);
    expect((await verifyReason({ ct: 'ly-do-khac', iv: 'iv3' }, history)).ok).toBe(false);
  });

  test('bài nộp: version hay nội dung bị sửa thì lệch nhật ký', async () => {
    const submission = { version: 1, encContent: { ct: 'bai-nop', iv: 'iv4' }, attachments: [] };
    const submitHash = await computeSubmissionHash({
      taskId: TASK.id,
      version: 1,
      encContent: submission.encContent,
      attachmentHashes: [],
    });
    const history = [{ action: 'submit', dataHash: submitHash }];
    expect((await verifySubmission(submission, TASK.id, history)).ok).toBe(true);
    expect((await verifySubmission({ ...submission, version: 2 }, TASK.id, history)).ok).toBe(false);
  });
});
