// Biên nhận cho từng dòng nhật ký (A GĐ7). Xem lý do ở shared/src/serverReceipts.js.
//
// Biên nhận KHÔNG lưu trong database: nó là bằng chứng để NGƯỜI DÙNG giữ. Server ký ngay sau khi
// ghi dòng nhật ký rồi trả kèm phản hồi của hành động. Nếu sau này server ký lại biên nhận theo dữ
// liệu đang có trong database thì biên nhận mất tác dụng: database bị viết lại thì biên nhận ký lại
// cũng "khớp".
import { buildEventReceiptStatement } from '@taskledger/shared';

/** @param {{ signer: import('./port/ports.js').ServerSigner }} deps */
export function makeReceiptIssuer({ signer }) {
  /**
   * @param {{ id: number, entryHash: string, createdAt: Date }} insertedEvent kết quả insertTaskEvent
   * @param {{ taskId: string, action: string, actorId: string, dataHash: string }} eventFields
   * @returns {Promise<object>} { eventId, taskId, action, actorId, dataHash, entryHash, createdAt, keyId, signature }
   */
  return async function issueEventReceipt(insertedEvent, { taskId, action, actorId, dataHash }) {
    const { keyId } = await signer.getServerSigningKey();
    const receiptFields = {
      eventId: Number(insertedEvent.id),
      taskId,
      action,
      actorId,
      dataHash,
      entryHash: insertedEvent.entryHash,
      createdAt: insertedEvent.createdAt.toISOString(),
      keyId,
    };
    return {
      ...receiptFields,
      signature: await signer.signWithServerKey(buildEventReceiptStatement(receiptFields)),
    };
  };
}
