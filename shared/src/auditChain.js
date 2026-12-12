// CHUỖI HASH của nhật ký task_events (A GĐ5).
//
// Vấn đề GĐ1 còn để lại: tài khoản ứng dụng không sửa được nhật ký (chỉ có INSERT, SELECT), nhưng
// người có quyền root MySQL thì vẫn UPDATE hay DELETE được một dòng cũ, và không ai biết.
//
// Cách vá: mỗi dòng nhật ký ghi thêm hai cột
//   prev_hash   = entry_hash của dòng NGAY TRƯỚC nó (dòng đầu tiên dùng 32 byte 0)
//   entry_hash  = SHA-256 của chính nội dung dòng này, KÈM prev_hash
// Các dòng móc vào nhau như mắt xích. Sửa một dòng ở giữa thì entry_hash của nó tính lại sẽ lệch;
// muốn che thì phải tính lại entry_hash của dòng đó VÀ mọi dòng phía sau (vì prev_hash của dòng sau
// đổi theo). Xóa một dòng thì dòng sau nó có prev_hash trỏ vào một hash không còn tồn tại.
// Đây cũng chính là ý tưởng "mỗi block chứa hash của block trước" của blockchain, nhưng chạy trên
// một database bình thường.
//
// Giới hạn (vá ở GĐ7): kẻ có root vẫn có thể tính lại TOÀN BỘ chuỗi từ chỗ sửa trở về sau. Muốn
// chặn thì phải đem hash cuối chuỗi (chain head) ra cất ở nơi kẻ đó không sửa được: biên nhận đã
// gửi cho người dùng, file mốc neo xuất ra ngoài.
//
// Một chuỗi CHUNG cho mọi nhiệm vụ (không phải mỗi nhiệm vụ một chuỗi): xóa sạch mọi dòng của một
// nhiệm vụ vẫn làm đứt chuỗi chung, nên vẫn bị phát hiện.
import { canonicalJson } from './canonicalJson.js';
import { sha256Hex, ZERO_HASH } from './hash.js';

/** prev_hash của dòng đầu tiên trong chuỗi. */
export const GENESIS_PREV_HASH = ZERO_HASH;

/**
 * entry_hash = SHA-256 của JSON chuẩn:
 *   { v: 1, prevHash, taskId, action, actorId, dataHash, createdAt }
 * hoặc, khi dòng có chữ ký người dùng (GĐ6):
 *   { v: 2, ...như trên, signature, signedAt }
 *
 * - Không có cột id: id do MySQL tự tăng, chỉ biết SAU khi INSERT, mà ta cần hash TRƯỚC khi INSERT.
 *   Thứ tự đã được prev_hash giữ, nên không cần id.
 * - createdAt là chuỗi ISO 8601 có mili giây (ví dụ "2026-12-12T01:02:03.456Z"). Server tự đặt thời
 *   điểm (không để MySQL tự điền) để tính được hash trước khi ghi; cột DATETIME(3) giữ đủ mili giây
 *   nên đọc ra tính lại vẫn đúng từng ký tự.
 *
 * @returns {Promise<string>} "0x" + 64 ký tự hex
 */
export function computeTaskEventHash({
  prevHash,
  taskId,
  action,
  actorId,
  dataHash,
  createdAt,
  signature = null,
  signedAt = null,
}) {
  const hashInput = {
    v: 1,
    prevHash: prevHash.toLowerCase(),
    taskId: taskId.toLowerCase(),
    action,
    actorId: actorId.toLowerCase(),
    dataHash: dataHash.toLowerCase(),
    createdAt: new Date(createdAt).toISOString(), // chấp nhận cả Date lẫn chuỗi, đưa về một dạng
  };
  // GĐ6: dòng có chữ ký của người dùng thì băm cả chữ ký (v: 2). Nhờ vậy root có xóa hay tráo chữ ký
  // trong dòng thì chuỗi cũng đứt như khi sửa bất kỳ cột nào khác.
  // Dòng ghi trước GĐ6 (chưa có chữ ký) vẫn dùng công thức v: 1, để chuỗi cũ không bị coi là hỏng.
  if (signature) {
    hashInput.v = 2;
    hashInput.signature = signature;
    hashInput.signedAt = new Date(signedAt).toISOString();
  }
  return sha256Hex(canonicalJson(hashInput));
}

/**
 * Kiểm cả chuỗi, từ dòng đầu đến dòng cuối. Hàm thuần: server dùng để kiểm toàn bảng; sau này trình
 * duyệt cũng dùng được.
 *
 * @param {Array<{ id, prevHash, entryHash, taskId, action, actorId, dataHash, createdAt, signature?, signedAt? }>} events
 *        ĐÃ sắp theo id tăng dần
 * @param {{ lastEventId: number, lastEntryHash: string } | null} chainHead dòng "đầu chuỗi" server
 *        lưu riêng. Có nó thì phát hiện được cả việc xóa các dòng CUỐI (không còn dòng sau để báo đứt).
 * @returns {Promise<{ ok: boolean, checkedCount: number, headHash: string,
 *                     brokenAt?: { id: number|null, reason: string } }>}
 */
export async function verifyTaskEventChain(events, chainHead = null) {
  let expectedPrevHash = GENESIS_PREV_HASH;
  let lastEventId = 0;
  for (const event of events) {
    if (event.prevHash.toLowerCase() !== expectedPrevHash) {
      return broken(event.id, 'prev_hash không trỏ vào dòng ngay trước: có dòng bị xóa hoặc chèn', event);
    }
    const recomputedHash = await computeTaskEventHash(event);
    if (recomputedHash !== event.entryHash.toLowerCase()) {
      return broken(event.id, 'entry_hash không khớp nội dung: dòng này đã bị sửa', event);
    }
    expectedPrevHash = recomputedHash;
    lastEventId = event.id;
  }

  // Dòng cuối của bảng phải đúng là dòng mà "đầu chuỗi" ghi nhận. Lệch nghĩa là các dòng cuối đã
  // bị xóa (hoặc ai đó ghi thẳng vào bảng không qua server).
  if (chainHead) {
    const headMatches =
      Number(chainHead.lastEventId) === Number(lastEventId) &&
      chainHead.lastEntryHash.toLowerCase() === expectedPrevHash;
    if (!headMatches) {
      return {
        ok: false,
        checkedCount: events.length,
        headHash: expectedPrevHash,
        brokenAt: { id: null, reason: 'Dòng cuối của bảng không khớp đầu chuỗi: có dòng cuối bị xóa' },
      };
    }
  }
  return { ok: true, checkedCount: events.length, headHash: expectedPrevHash };

  function broken(id, reason, event) {
    return {
      ok: false,
      checkedCount: events.indexOf(event),
      headHash: expectedPrevHash,
      brokenAt: { id, reason },
    };
  }
}
