// Luật của phần LEDGER (A GĐ3 microservice): khi nào neo, và so một mốc trên chain với dữ liệu hiện
// tại ra sao. Luật thuần: không biết chain, MySQL hay HTTP, nên test được không cần gì chạy.
//
// Nhắc lại vì sao so MỘT dòng là đủ: entry_hash của dòng N được tính từ prev_hash, mà prev_hash lại là
// entry_hash của dòng N-1... Nên khi cả chuỗi còn liền (phép kiểm GĐ5) VÀ dòng N còn đúng hash đã neo,
// thì không dòng nào từ 1 tới N bị sửa, xóa hay chèn kể từ lúc neo.

/** Chuẩn hóa hash về dạng 0x + chữ thường để so (MySQL và chain có thể trả hoa/thường khác nhau). */
export const normalizeHash = hash => String(hash).toLowerCase();

/**
 * Có nên neo đầu chuỗi lúc này không.
 * @param {{ lastEventId: number }} chainHead  đầu chuỗi nhật ký hiện tại
 * @param {{ lastEventId: number } | null} latestAnchor  mốc mới nhất đã có trên chain
 * @returns {{ shouldAnchor: true } | { shouldAnchor: false, reason: string, message: string }}
 */
export function planAnchor(chainHead, latestAnchor) {
  if (chainHead.lastEventId === 0) {
    return {
      shouldAnchor: false,
      reason: 'EMPTY_LOG',
      message: 'Nhật ký chưa có dòng nào: chưa có gì để neo.',
    };
  }
  // Contract chỉ nhận lastEventId TĂNG dần. Không có dòng mới thì neo lại là tốn phí vô ích (và contract
  // cũng từ chối), nên bỏ qua. Đây là trường hợp thường gặp của job định kỳ lúc không ai thao tác.
  if (latestAnchor && chainHead.lastEventId <= latestAnchor.lastEventId) {
    return {
      shouldAnchor: false,
      reason: 'NOTHING_NEW',
      message: `Không có dòng nhật ký mới kể từ mốc gần nhất (dòng #${latestAnchor.lastEventId}).`,
    };
  }
  return { shouldAnchor: true };
}

/**
 * So một mốc trên chain với hash hiện tại của đúng dòng đó trong database.
 * @param {{ index: number, lastEventId: number, entryHash: string }} anchor
 * @param {string | null} currentEntryHash  null nếu dòng đó không còn trong database
 * @returns {{ ok: true } | { ok: false, reason: 'ANCHOR_EVENT_MISSING' | 'ANCHOR_MISMATCH', message: string }}
 */
export function compareAnchor(anchor, currentEntryHash) {
  if (currentEntryHash === null) {
    return {
      ok: false,
      reason: 'ANCHOR_EVENT_MISSING',
      message: `Mốc #${anchor.index}: dòng nhật ký #${anchor.lastEventId} không còn trong database.`,
    };
  }
  if (normalizeHash(currentEntryHash) !== normalizeHash(anchor.entryHash)) {
    return {
      ok: false,
      reason: 'ANCHOR_MISMATCH',
      message: `Mốc #${anchor.index}: dòng #${anchor.lastEventId} có hash khác hash đã neo, lịch sử trước dòng này đã bị viết lại.`,
    };
  }
  return { ok: true };
}

/**
 * Gộp kết quả kiểm cả chuỗi (GĐ5) và kết quả so từng mốc thành một câu trả lời cho Quản trị viên.
 * @param {{ ok: boolean, checkedCount: number }} logCheck
 * @param {Array<{ anchor: object, result: ReturnType<typeof compareAnchor> }>} anchorChecks
 */
export function summarizeVerification(logCheck, anchorChecks) {
  const problems = anchorChecks
    .filter(check => !check.result.ok)
    .map(check => ({ index: check.anchor.index, lastEventId: check.anchor.lastEventId, ...check.result }));

  if (!logCheck.ok) {
    return {
      ok: false,
      reason: 'CHAIN_BROKEN',
      message: 'Chuỗi hash của nhật ký đang đứt: xem mục "Kiểm chuỗi hash".',
      checkedAnchors: anchorChecks.length,
      problems,
      log: logCheck,
    };
  }
  if (problems.length > 0) {
    return {
      ok: false,
      reason: problems[0].reason,
      message: `${problems.length}/${anchorChecks.length} mốc trên chain không khớp database. ${problems[0].message}`,
      checkedAnchors: anchorChecks.length,
      problems,
    };
  }
  if (anchorChecks.length === 0) {
    return { ok: true, message: 'Chain chưa có mốc neo nào để so.', checkedAnchors: 0, problems };
  }
  // Mốc mới nhất bao trùm các mốc trước, nên báo theo nó.
  const newest = anchorChecks[anchorChecks.length - 1].anchor;
  return {
    ok: true,
    message: `Khớp cả ${anchorChecks.length} mốc trên chain: ${newest.eventCount} dòng đầu tiên không đổi kể từ lần neo gần nhất.`,
    checkedAnchors: anchorChecks.length,
    eventsSinceLatestAnchor: logCheck.checkedCount - newest.eventCount,
    problems,
  };
}
