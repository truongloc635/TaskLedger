// Test M07 GĐ5: kiểm form giao/nộp (R07) và dựng body POST /tasks, tự kiểm formHash trước khi ký.
import { describe, test, expect } from 'vitest';
import { computeFormHash } from '@taskledger/shared';
import {
  validateAssignForm,
  validateSubmitForm,
  localInputToSeconds,
  toLocalInputValue,
} from '../../src/tasks/formValidation.js';
import { buildCreateTaskBody, verifyFormHash } from '../../src/tasks/taskCrypto.js';
import {
  generateUserKeys,
  unlockPrivateKey,
  unwrapKey,
  taskKeyInfo,
  decryptText,
} from '../../src/crypto/index.js';

const NOW_MS = Date.UTC(2026, 11, 11, 8, 0);
const HOUR_MS = 60 * 60 * 1000;

const validAssignValues = () => ({
  title: 'Rà soát hợp đồng',
  description: 'Kiểm tra toàn bộ điều khoản thanh toán.',
  classification: 2,
  memberIds: ['staff-a', 'staff-b'],
  submitterId: 'staff-a',
  deadlineLocal: toLocalInputValue(NOW_MS + 3 * HOUR_MS),
  files: [],
});

describe('validateAssignForm (R07)', () => {
  test('form đúng thì không có lỗi', () => {
    expect(validateAssignForm(validAssignValues(), { leaderClearance: 3, nowMs: NOW_MS })).toEqual({});
  });

  test.each([
    ['title', { title: 'Abcd' }],
    ['title', { title: 'x'.repeat(151) }],
    ['description', { description: 'ngắn' }],
    ['classification', { classification: 3 }], // Lãnh đạo cấp 2 không giao được Tuyệt mật
    ['members', { memberIds: [], submitterId: '' }],
    ['members', { memberIds: Array.from({ length: 11 }, (_, index) => `s${index}`), submitterId: 's0' }],
    ['submitter', { submitterId: 'staff-c' }], // người nộp không thuộc thành viên
    ['deadline', { deadlineLocal: toLocalInputValue(NOW_MS + 30 * 60 * 1000) }], // chưa đủ 1 giờ
    ['files', { files: Array.from({ length: 6 }, (_, index) => ({ name: `f${index}.pdf`, size: 1 })) }],
  ])('báo lỗi ở trường %s', (fieldName, override) => {
    const errors = validateAssignForm(
      { ...validAssignValues(), ...override },
      { leaderClearance: 2, nowMs: NOW_MS },
    );
    expect(errors[fieldName]).toBeTruthy();
  });

  test('đếm ký tự sau khi bỏ khoảng trắng hai đầu: 4 chữ + khoảng trắng vẫn là thiếu', () => {
    const errors = validateAssignForm(
      { ...validAssignValues(), title: '   Abcd    ' },
      { leaderClearance: 3, nowMs: NOW_MS },
    );
    expect(errors.title).toBeTruthy();
  });

  test('ô datetime-local đổi đúng ra giây Unix', () => {
    const timeMs = NOW_MS + 5 * HOUR_MS;
    expect(localInputToSeconds(toLocalInputValue(timeMs))).toBe(timeMs / 1000);
  });
});

describe('validateSubmitForm (R07)', () => {
  test('nội dung 10 đến 10000 ký tự, ghi chú tối đa 300', () => {
    expect(validateSubmitForm({ content: 'Đã làm xong phần 1.', note: '', files: [] })).toEqual({});
    expect(validateSubmitForm({ content: 'quá ngắn', note: '', files: [] }).content).toBeTruthy();
    expect(validateSubmitForm({ content: 'x'.repeat(10001), note: '', files: [] }).content).toBeTruthy();
    expect(
      validateSubmitForm({ content: 'Đủ dài rồi nhé.', note: 'y'.repeat(301), files: [] }).note,
    ).toBeTruthy();
  });
});

describe('buildCreateTaskBody và verifyFormHash', () => {
  async function createPerson(id, wallet) {
    const { publicKeyJwk, encPrivateKey } = await generateUserKeys('mat-khau-khoa-thu');
    return {
      id,
      wallet,
      publicKey: publicKeyJwk,
      privateKey: await unlockPrivateKey(encPrivateKey, 'mat-khau-khoa-thu'),
    };
  }

  test('mỗi thành viên và Lãnh đạo mở được khóa của mình; hash khớp thì cho ký, server tráo ví thì không', async () => {
    const leader = await createPerson('11111111-1111-4111-8111-111111111111', null);
    const memberA = await createPerson('22222222-2222-4222-8222-222222222222', '0x' + 'a'.repeat(40));
    const memberB = await createPerson('33333333-3333-4333-8333-333333333333', '0x' + 'b'.repeat(40));
    const form = {
      title: 'Rà soát hợp đồng',
      description: 'Kiểm tra toàn bộ điều khoản thanh toán.',
      classification: 2,
      deadlineSeconds: 1_900_000_000,
      members: [memberA, memberB],
      submitterId: memberA.id,
      files: [],
    };

    const { body, attachmentHashes } = await buildCreateTaskBody(form, leader);
    expect(JSON.stringify(body)).not.toContain('Rà soát'); // không có chữ rõ nào trong body

    for (const person of [leader, memberA, memberB]) {
      const keyWrap =
        person === leader ? body.leaderKeyWrap : body.members.find(m => m.userId === person.id).keyWrap;
      const taskKey = await unwrapKey(keyWrap, person.privateKey, taskKeyInfo(body.id, person.id));
      expect(await decryptText(taskKey, body.encTitle)).toBe('Rà soát hợp đồng');
    }

    // Giả lập câu trả lời trung thực của server
    const memberWallets = [memberA.wallet, memberB.wallet].sort();
    const formHash = await computeFormHash({
      encTitle: body.encTitle,
      encDescription: body.encDescription,
      attachmentHashes,
      classification: 2,
      deadlineSeconds: 1_900_000_000,
      memberWallets,
      submitterWallet: memberA.wallet,
    });
    const honestResponse = {
      id: body.id,
      formHash,
      createTaskArgs: {
        formHash,
        classification: 2,
        members: memberWallets,
        submitter: memberA.wallet,
        deadline: 1_900_000_000,
      },
    };
    expect(await verifyFormHash(body, attachmentHashes, honestResponse, form.members)).toBe(true);

    // Server bị chiếm: thay ví người nộp bằng ví của kẻ gian
    const swappedSubmitter = {
      ...honestResponse,
      createTaskArgs: { ...honestResponse.createTaskArgs, submitter: '0x' + 'e'.repeat(40) },
    };
    expect(await verifyFormHash(body, attachmentHashes, swappedSubmitter, form.members)).toBe(false);

    // Server trả hash khác (form khác)
    const otherHash = { ...honestResponse, formHash: '0x' + '1'.repeat(64) };
    expect(await verifyFormHash(body, attachmentHashes, otherHash, form.members)).toBe(false);
  });
});
