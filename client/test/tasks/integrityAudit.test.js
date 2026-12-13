// Test tab "Kiểm tra toàn vẹn" (A GĐ7, tasks/integrityAudit.js). Dữ liệu dựng bằng ĐÚNG công thức của
// server: hash dòng (computeTaskEventHash), chữ ký người làm (buildActionStatement) và biên nhận
// (buildEventReceiptStatement), ký bằng khóa Web Crypto thật. Rồi lần lượt giả từng kiểu gian lận.
import { describe, test, expect, vi } from 'vitest';
import {
  buildActionStatement,
  buildEventReceiptStatement,
  computeTaskEventHash,
  GENESIS_PREV_HASH,
  serverKeyIdFor,
  ZERO_HASH,
} from '@taskledger/shared';
import { bytesToBase64, textToBytes } from '../../src/crypto/encoding.js';

vi.mock('../../src/api/client.js', () => ({ api: { get: vi.fn() } }));
const { auditTaskHistory } = await import('../../src/tasks/integrityAudit.js');

const subtle = globalThis.crypto.subtle;
const TASK_ID = '44444444-4444-4444-8444-444444444444';
const LEADER_ID = '11111111-1111-4111-8111-111111111111';
const STAFF_ID = '22222222-2222-4222-8222-222222222222';

async function newSigner() {
  const keyPair = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const { crv, kty, x, y } = await subtle.exportKey('jwk', keyPair.publicKey);
  const sign = async statement =>
    bytesToBase64(
      new Uint8Array(
        await subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keyPair.privateKey, textToBytes(statement)),
      ),
    );
  return { publicKey: { crv, kty, x, y }, sign };
}

const leaderSigner = await newSigner();
const staffSigner = await newSigner();
const serverSigner = await newSigner();
const serverKey = { publicKey: serverSigner.publicKey, keyId: await serverKeyIdFor(serverSigner.publicKey) };

/** Một dòng nhật ký hợp lệ y như GET /history trả về, cùng biên nhận server cấp cho dòng đó. */
async function buildSignedEvent({ id, action, actorId, signer, dataHash, prevHash, at }) {
  const signedAt = new Date(new Date(at).getTime() - 500).toISOString();
  const signature = await signer.sign(
    buildActionStatement({ taskId: TASK_ID, action, actorId, dataHash, signedAt }),
  );
  const entryHash = await computeTaskEventHash({
    taskId: TASK_ID,
    action,
    actorId,
    dataHash,
    prevHash,
    createdAt: at,
    signature,
    signedAt,
  });
  const historyItem = {
    id,
    action,
    actorId,
    actorName: 'Người thử',
    actorSigningPublicKey: signer.publicKey,
    dataHash,
    signature,
    signedAt,
    prevHash,
    entryHash,
    at,
  };
  const receiptFields = {
    eventId: id,
    taskId: TASK_ID,
    action,
    actorId,
    dataHash,
    entryHash,
    createdAt: at,
    keyId: serverKey.keyId,
  };
  const receipt = {
    ...receiptFields,
    signature: await serverSigner.sign(buildEventReceiptStatement(receiptFields)),
  };
  return { historyItem, receipt };
}

const createEvent = await buildSignedEvent({
  id: 10,
  action: 'create',
  actorId: LEADER_ID,
  signer: leaderSigner,
  dataHash: '0x' + 'ab'.repeat(32),
  prevHash: GENESIS_PREV_HASH,
  at: '2026-12-12T01:00:00.000Z',
});
const acceptEvent = await buildSignedEvent({
  id: 13, // các dòng 11, 12 của nhiệm vụ khác: trình duyệt không thấy, prev_hash trỏ vào dòng 12
  action: 'accept',
  actorId: STAFF_ID,
  signer: staffSigner,
  dataHash: ZERO_HASH,
  prevHash: '0x' + 'cd'.repeat(32),
  at: '2026-12-12T02:00:00.000Z',
});
const history = [createEvent.historyItem, acceptEvent.historyItem];
const receipts = [createEvent.receipt, acceptEvent.receipt];
const audit = (overrides = {}) =>
  auditTaskHistory({ taskId: TASK_ID, history, receipts, trustedServerKey: serverKey, ...overrides });

describe('auditTaskHistory (A GĐ7)', () => {
  test('dữ liệu nguyên vẹn: mọi hash, chữ ký, biên nhận đều khớp', async () => {
    const result = await audit();
    expect(result.ok).toBe(true);
    expect(result.rows.map(row => [row.hashOk, row.signatureStatus, row.receiptStatus])).toEqual([
      [true, 'ok', 'ok'],
      [true, 'ok', 'ok'],
    ]);
  });

  test('sửa một cột trong database mà không tính lại hash: hash dòng lệch', async () => {
    const tampered = [
      { ...createEvent.historyItem, dataHash: '0x' + 'ee'.repeat(32) },
      acceptEvent.historyItem,
    ];
    const result = await audit({ history: tampered });
    expect(result.ok).toBe(false);
    expect(result.rows[0].hashOk).toBe(false);
  });

  test('root viết lại dòng VÀ tính lại hash: hash dòng khớp nhưng biên nhận bắt được', async () => {
    const rewrittenItem = { ...createEvent.historyItem, dataHash: '0x' + 'ee'.repeat(32) };
    rewrittenItem.entryHash = await computeTaskEventHash({
      ...rewrittenItem,
      taskId: TASK_ID,
      createdAt: rewrittenItem.at,
    });
    const result = await audit({ history: [rewrittenItem, acceptEvent.historyItem] });
    expect(result.rows[0].hashOk).toBe(true);
    expect(result.rows[0].receiptStatus).toBe('rewritten');
    // Chữ ký của Lãnh đạo cũng không còn khớp dữ liệu mới: root không có khóa ký của Lãnh đạo.
    expect(result.rows[0].signatureStatus).toBe('bad');
    expect(result.ok).toBe(false);
  });

  test('dòng có biên nhận bị xóa khỏi nhật ký: báo "đã biến mất"', async () => {
    const result = await audit({ history: [createEvent.historyItem] });
    expect(result.ok).toBe(false);
    expect(result.receipts.find(receiptResult => receiptResult.eventId === 13).status).toBe('missing');
  });

  test('server tự ghi một dòng dưới tên Nhân viên (ký bằng khóa khác): chữ ký sai', async () => {
    const forgerSigner = await newSigner();
    const forged = await buildSignedEvent({
      id: 13,
      action: 'accept',
      actorId: STAFF_ID,
      signer: forgerSigner,
      dataHash: ZERO_HASH,
      prevHash: '0x' + 'cd'.repeat(32),
      at: '2026-12-12T02:00:00.000Z',
    });
    const forgedItem = { ...forged.historyItem, actorSigningPublicKey: staffSigner.publicKey };
    const result = await audit({ history: [createEvent.historyItem, forgedItem], receipts: [] });
    expect(result.rows[1].hashOk).toBe(true);
    expect(result.rows[1].signatureStatus).toBe('bad');
    expect(result.ok).toBe(false);
  });

  test('biên nhận bị sửa, hoặc ký bằng khóa server lạ: không được tin', async () => {
    const editedReceipt = { ...acceptEvent.receipt, entryHash: '0x' + '12'.repeat(32) };
    const editedResult = await audit({ receipts: [editedReceipt] });
    expect(editedResult.receipts[0].status).toBe('bad-signature');

    const otherServer = await newSigner();
    const otherKey = { publicKey: otherServer.publicKey, keyId: await serverKeyIdFor(otherServer.publicKey) };
    const unknownKeyResult = await audit({ trustedServerKey: otherKey });
    expect(unknownKeyResult.receipts.every(receiptResult => receiptResult.status === 'unknown-key')).toBe(
      true,
    );
    expect(unknownKeyResult.ok).toBe(false);
  });

  test('dòng ghi trước GĐ6 (chưa ký, hash v1) vẫn hợp lệ, chỉ ghi chú "chưa ký"', async () => {
    const legacyItem = {
      ...createEvent.historyItem,
      signature: null,
      signedAt: null,
      actorSigningPublicKey: null,
    };
    legacyItem.entryHash = await computeTaskEventHash({
      ...legacyItem,
      taskId: TASK_ID,
      createdAt: legacyItem.at,
    });
    const result = await audit({ history: [legacyItem], receipts: [] });
    expect(result.rows[0]).toMatchObject({
      hashOk: true,
      signatureStatus: 'unsigned',
      receiptStatus: 'none',
    });
    expect(result.ok).toBe(true);
  });
});
