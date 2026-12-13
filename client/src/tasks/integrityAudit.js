// Kiểm toàn vẹn nhật ký của MỘT nhiệm vụ ngay trên trình duyệt (A GĐ7, tab "Kiểm tra toàn vẹn").
//
// Ba phép kiểm cho mỗi dòng nhật ký, mỗi phép chặn một kiểu gian lận:
//   1. Hash dòng: tự tính lại entry_hash từ các cột của dòng (công thức chung shared/auditChain.js).
//      Lệch nghĩa là có cột bị sửa trong database mà không tính lại hash.
//   2. Chữ ký người làm: kiểm chữ ký GĐ6 bằng khóa ký công khai của người làm. Sai nghĩa là dòng này
//      không phải do người đó làm (server hay kẻ chiếm server tự ghi).
//   3. Biên nhận: biên nhận đã cất phải có chữ ký server đúng, và dòng nhật ký cùng số phải còn đó với
//      CÙNG entry_hash. Lệch nghĩa là lịch sử đã bị viết lại sau khi mình nhận biên nhận, kể cả khi
//      người viết lại đã tính lại hết cả chuỗi (phép 1 không bắt được trường hợp đó).
//
// Giới hạn: trình duyệt chỉ thấy các dòng của nhiệm vụ này, không thấy cả chuỗi (các dòng xen giữa là
// của nhiệm vụ khác, mình không có quyền xem). Kiểm cả chuỗi là việc của Quản trị viên (GĐ5, mốc neo).
//
// Hàm thuần (không gọi API, không đọc localStorage): test truyền dữ liệu vào là kiểm được.
import { buildActionStatement, buildEventReceiptStatement, computeTaskEventHash } from '@taskledger/shared';
import { verifyEcdsaSignature } from '../crypto/signing.js';

/**
 * @param {object} input
 * @param {string} input.taskId
 * @param {object[]} input.history  các dòng từ GET /tasks/:id/history
 * @param {object[]} input.receipts biên nhận đã cất của nhiệm vụ này
 * @param {{ publicKey: object, keyId: string } | null} input.trustedServerKey khóa server đã ghi nhớ
 * @returns {Promise<{ ok: boolean, rows: object[], receipts: object[] }>}
 *   rows[i]: { eventId, hashOk, signatureStatus: 'ok' | 'bad' | 'unsigned' | 'no-key', receiptStatus }
 *   receipts[i]: { eventId, status: 'ok' | 'bad-signature' | 'unknown-key' | 'missing' | 'rewritten', message }
 */
export async function auditTaskHistory({ taskId, history, receipts, trustedServerKey }) {
  const rowResults = [];
  for (const historyItem of history) {
    const eventFields = {
      taskId,
      action: historyItem.action,
      actorId: historyItem.actorId,
      dataHash: historyItem.dataHash,
      signature: historyItem.signature,
      signedAt: historyItem.signedAt,
    };
    const recomputedHash = await computeTaskEventHash({
      ...eventFields,
      prevHash: historyItem.prevHash,
      createdAt: historyItem.at,
    });
    rowResults.push({
      eventId: historyItem.id,
      hashOk: recomputedHash === historyItem.entryHash.toLowerCase(),
      signatureStatus: await checkActorSignature(historyItem, eventFields),
      receiptStatus: 'none',
    });
  }

  const historyById = new Map(history.map(historyItem => [historyItem.id, historyItem]));
  const receiptResults = [];
  for (const receipt of receipts) {
    const receiptResult = await checkReceipt(receipt, historyById, trustedServerKey);
    receiptResults.push(receiptResult);
    const matchingRow = rowResults.find(rowResult => rowResult.eventId === receipt.eventId);
    if (matchingRow) matchingRow.receiptStatus = receiptResult.status;
  }

  // Dòng chưa ký (ghi trước GĐ6) không tính là lỗi: đó là dữ liệu cũ hợp lệ, giao diện chỉ ghi chú.
  const ok =
    rowResults.every(
      rowResult => rowResult.hashOk && ['ok', 'unsigned'].includes(rowResult.signatureStatus),
    ) && receiptResults.every(receiptResult => receiptResult.status === 'ok');
  return { ok, rows: rowResults, receipts: receiptResults };
}

async function checkActorSignature(historyItem, eventFields) {
  if (!historyItem.signature) return 'unsigned';
  if (!historyItem.actorSigningPublicKey) return 'no-key';
  const statement = buildActionStatement({ ...eventFields, signedAt: historyItem.signedAt });
  return (await verifyEcdsaSignature(historyItem.actorSigningPublicKey, statement, historyItem.signature))
    ? 'ok'
    : 'bad';
}

async function checkReceipt(receipt, historyById, trustedServerKey) {
  const eventId = receipt.eventId;
  if (!trustedServerKey || receipt.keyId?.toLowerCase() !== trustedServerKey.keyId) {
    return { eventId, status: 'unknown-key', message: 'Biên nhận ký bằng khóa khác khóa server đã ghi nhớ.' };
  }
  if (
    !(await verifyEcdsaSignature(
      trustedServerKey.publicKey,
      buildEventReceiptStatement(receipt),
      receipt.signature,
    ))
  ) {
    return {
      eventId,
      status: 'bad-signature',
      message: 'Chữ ký server trên biên nhận không đúng (biên nhận bị sửa).',
    };
  }
  const historyItem = historyById.get(eventId);
  if (!historyItem) {
    return { eventId, status: 'missing', message: `Dòng nhật ký #${eventId} trong biên nhận đã biến mất.` };
  }
  if (historyItem.entryHash.toLowerCase() !== receipt.entryHash.toLowerCase()) {
    return {
      eventId,
      status: 'rewritten',
      message: `Dòng #${eventId} có hash khác biên nhận: lịch sử đã bị viết lại.`,
    };
  }
  return { eventId, status: 'ok', message: 'Khớp biên nhận.' };
}
