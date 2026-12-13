// MỐC NEO của chuỗi nhật ký (A GĐ7): "lúc này đầu chuỗi là dòng N, hash H", có chữ ký server.
//
// Cách dùng: Quản trị viên xuất mốc neo định kỳ (nút trên trang quản trị, hoặc lệnh
// `npm run anchor:export -w server`) rồi CẤT FILE Ở NƠI KHÁC máy database. Khi cần kiểm, nạp file lại:
//   1. Chữ ký server trên mốc neo đúng không (file không bị sửa, không phải tự bịa).
//   2. Chuỗi hiện tại có liền mạch không (phép kiểm GĐ5).
//   3. Dòng N hiện tại có còn đúng hash H không.
// Vì entry_hash của dòng N được tính từ prev_hash, mà prev_hash lại là entry_hash dòng N-1..., nên (2)
// và (3) cùng đúng nghĩa là KHÔNG dòng nào từ 1 tới N bị sửa, xóa hay chèn kể từ lúc xuất mốc neo, dù
// người sửa có quyền root và đã tính lại cả chuỗi. Đây là chỗ GĐ5 một mình không làm được.
import { z } from 'zod';
import { buildChainAnchorStatement } from '@taskledger/shared';
import { getServerSigningKey, isSignedByServerKey, signWithServerKey } from './serverSigningKey.js';
import { findTaskEventEntryHash, readChainHeadSnapshot, verifyTaskEventLog } from '../db/taskEvents.js';

const sha256HexSchema = z.string().regex(/^0x[0-9a-f]{64}$/i);

/** Hình dạng một file mốc neo nạp lên. strict: trường lạ là file đã bị can thiệp hoặc nạp nhầm file. */
export const chainAnchorSchema = z
  .object({
    lastEventId: z.number().int().min(0),
    lastEntryHash: sha256HexSchema,
    eventCount: z.number().int().min(0),
    issuedAt: z.string().datetime({ precision: 3 }),
    keyId: sha256HexSchema,
    signature: z.string().regex(/^[A-Za-z0-9+/]{86}==$/), // 64 byte r ‖ s
  })
  .strict();

/** Tạo mốc neo của đầu chuỗi hiện tại. */
export async function createChainAnchor() {
  const { keyId } = await getServerSigningKey();
  const chainHead = await readChainHeadSnapshot();
  const anchorFields = { ...chainHead, issuedAt: new Date().toISOString(), keyId };
  return { ...anchorFields, signature: await signWithServerKey(buildChainAnchorStatement(anchorFields)) };
}

/**
 * Kiểm một mốc neo cũ với dữ liệu hiện tại.
 * @returns {Promise<{ ok: boolean, reason?: string, message: string, eventsSinceAnchor?: number, chain?: object }>}
 */
export async function verifyChainAnchor(anchor) {
  const { keyId } = await getServerSigningKey();
  if (anchor.keyId.toLowerCase() !== keyId) {
    return {
      ok: false,
      reason: 'UNKNOWN_KEY',
      message: 'Mốc neo được ký bằng khóa khác khóa hiện tại của server: không xác nhận được.',
    };
  }
  if (!(await isSignedByServerKey(buildChainAnchorStatement(anchor), anchor.signature))) {
    return { ok: false, reason: 'BAD_SIGNATURE', message: 'Chữ ký trên mốc neo không đúng: file đã bị sửa.' };
  }

  const chain = await verifyTaskEventLog();
  if (!chain.ok) {
    return { ok: false, reason: 'CHAIN_BROKEN', message: 'Chuỗi nhật ký hiện tại đã đứt.', chain };
  }
  // Mốc neo của chuỗi rỗng (xuất trước khi có hành động nào): không có dòng nào để so.
  if (anchor.lastEventId === 0) {
    return {
      ok: true,
      message: 'Mốc neo của chuỗi rỗng: không có gì để so.',
      eventsSinceAnchor: chain.checkedCount,
    };
  }
  const currentEntryHash = await findTaskEventEntryHash(anchor.lastEventId);
  if (!currentEntryHash) {
    return {
      ok: false,
      reason: 'ANCHOR_EVENT_MISSING',
      message: `Dòng nhật ký số ${anchor.lastEventId} trong mốc neo không còn trong database.`,
    };
  }
  if (currentEntryHash.toLowerCase() !== anchor.lastEntryHash.toLowerCase()) {
    return {
      ok: false,
      reason: 'ANCHOR_MISMATCH',
      message: `Dòng số ${anchor.lastEventId} có hash khác mốc neo: lịch sử trước mốc này đã bị viết lại.`,
    };
  }
  return {
    ok: true,
    message: `${anchor.eventCount} dòng đầu tiên không đổi kể từ ${anchor.issuedAt}.`,
    eventsSinceAnchor: chain.checkedCount - anchor.eventCount,
  };
}
