// Use case của phần LEDGER (A GĐ3 microservice): neo đầu chuỗi nhật ký lên chain và kiểm database với
// các mốc đã neo. Nhận phụ thuộc qua makeLedgerService(deps) như identity và task: không biết ethers,
// MySQL hay express, test được bằng port giả.
import { compareAnchor, planAnchor, summarizeVerification } from '../domain/anchorRules.js';

const LIST_LIMIT = 20; // trang quản trị chỉ hiện 20 mốc mới nhất

/**
 * @param {object} deps
 * @param {import('./port/ports.js').TaskLog} deps.taskLog
 * @param {import('./port/ports.js').AnchorRegistry} deps.anchorRegistry
 */
export function makeLedgerService({ taskLog, anchorRegistry }) {
  // Lượt neo đang chạy (nếu có). Vì sao: job định kỳ và nút "Neo ngay" có thể chạy đúng cùng lúc; cả
  // hai cùng đọc đầu chuỗi rồi cùng gửi giao dịch thì giao dịch sau bị contract từ chối (lastEventId
  // không tăng). Người đến sau đợi và nhận chung kết quả của lượt đang chạy.
  let runningAnchor = null;

  async function anchorOnce() {
    const chainHead = await taskLog.readChainHead();
    const latestAnchor = await anchorRegistry.readLatestAnchor();
    const plan = planAnchor(chainHead, latestAnchor);
    if (!plan.shouldAnchor) return { anchored: false, reason: plan.reason, message: plan.message };

    const anchor = await anchorRegistry.submitAnchor({
      lastEventId: chainHead.lastEventId,
      eventCount: chainHead.eventCount,
      entryHash: chainHead.lastEntryHash,
    });
    return {
      anchored: true,
      anchor,
      message: `Đã neo mốc #${anchor.index}: ${anchor.eventCount} dòng, dòng cuối #${anchor.lastEventId}, block ${anchor.blockNumber}.`,
    };
  }

  /** Neo đầu chuỗi lúc này nếu có dòng mới. */
  function anchorNow() {
    if (!runningAnchor) {
      runningAnchor = anchorOnce().finally(() => {
        runningAnchor = null;
      });
    }
    return runningAnchor;
  }

  /** Trạng thái chain và các mốc mới nhất (mới trước) cho trang quản trị. */
  async function getOverview() {
    const status = await anchorRegistry.getStatus();
    const allAnchors = await anchorRegistry.readAnchors();
    const newestAnchors = allAnchors.slice(-LIST_LIMIT).reverse();
    const blockTimes = await anchorRegistry.readBlockTimes(newestAnchors.map(anchor => anchor.blockNumber));
    return {
      ...status,
      anchors: newestAnchors.map(anchor => ({
        ...anchor,
        anchoredAt: blockTimes.get(anchor.blockNumber) ?? null,
      })),
    };
  }

  /** So MỌI mốc trên chain với database hiện tại. */
  async function verifyAgainstChain() {
    const logCheck = await taskLog.verifyLog();
    const anchors = await anchorRegistry.readAnchors();
    const anchorChecks = [];
    // Tuần tự từng mốc cho dễ đọc: số mốc nhỏ (vài trăm), mỗi lần chỉ là một câu SELECT theo khóa chính.
    for (const anchor of anchors) {
      const currentEntryHash = await taskLog.findEntryHash(anchor.lastEventId);
      anchorChecks.push({ anchor, result: compareAnchor(anchor, currentEntryHash) });
    }
    return summarizeVerification(logCheck, anchorChecks);
  }

  return { anchorNow, getOverview, verifyAgainstChain };
}
