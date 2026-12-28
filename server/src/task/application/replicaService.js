// Use case BẢN SAO IPFS (A GĐ1 bản sao): đóng đoạn nhật ký mới thành gói, ký, đưa lên IPFS, ghi sổ.
// Nhận phụ thuộc qua makeReplicaService(deps) như các use case khác: không biết MySQL hay kubo, test
// được bằng port giả.
//
// Một gói (xem shared/src/replicaBundle.js):
//   phần đầu: seq, prevCid, fromEventId, lastEventId, eventCount, prevEntryHash, lastEntryHash,
//             createdAt, keyId, contentHash, signature (khóa ký biên nhận của server, GĐ7)
//   nội dung: events (các dòng nhật ký), tasks (ảnh chụp nhiệm vụ liên quan, vẫn ở dạng bản mã)
import {
  canonicalJson,
  sha256Hex,
  ZERO_HASH,
  REPLICA_BUNDLE_KIND,
  REPLICA_BUNDLE_VERSION,
  computeReplicaContentHash,
  buildReplicaStatement,
  verifyReplicaBundle,
} from '@taskledger/shared';
import { planReplicaBundle } from '../domain/replicaRules.js';

const LIST_LIMIT = 20; // trang quản trị chỉ hiện 20 gói mới nhất
// Một lượt đóng tối đa bao nhiêu gói. Lần đầu bật trên server đã có nhiều nhật ký thì cần vài gói để
// đuổi kịp; giới hạn để một lượt không chạy quá lâu, phần còn lại để lượt sau.
const MAX_BUNDLES_PER_RUN = 20;

/**
 * @param {object} deps
 * @param {object} deps.replicas  infra/mysql/replicaRepository.js
 * @param {object} deps.ipfs      infra/ipfs/ipfsClient.js
 * @param {object} deps.signer    infra/security/serverSigningKey.js
 * @param {object} deps.taskEvents  infra/mysql/taskEventRepository.js (đầu chuỗi, cho trang quản trị)
 * @param {number} deps.maxEventsPerBundle
 */
export function makeReplicaService({ replicas, ipfs, signer, taskEvents, maxEventsPerBundle }) {
  // Lượt đóng gói đang chạy (nếu có). Job định kỳ và nút "Đóng gói ngay" có thể chạy cùng lúc; cả hai
  // cùng đọc gói mới nhất rồi cùng ghi gói số tiếp theo thì lượt sau lỗi khóa chính. Người đến sau đợi
  // và nhận chung kết quả của lượt đang chạy (giống anchorNow của ledger).
  let runningPublish = null;

  async function publishOneBundle() {
    const latestBundle = await replicas.readLatestBundle();
    const segment = await replicas.readSegmentAfter(latestBundle?.lastEventId ?? 0, maxEventsPerBundle);
    const plan = planReplicaBundle(latestBundle, segment);
    if (!plan.shouldPublish) return { published: false, reason: plan.reason, message: plan.message };

    const { keyId } = await signer.getServerSigningKey();
    const header = {
      kind: REPLICA_BUNDLE_KIND,
      v: REPLICA_BUNDLE_VERSION,
      seq: (latestBundle?.seq ?? 0) + 1,
      prevCid: latestBundle?.cid ?? null,
      fromEventId: segment.events[0].id,
      lastEventId: segment.events.at(-1).id,
      eventCount: segment.eventCount,
      prevEntryHash: latestBundle?.lastEntryHash ?? ZERO_HASH,
      lastEntryHash: segment.events.at(-1).entryHash,
      createdAt: new Date().toISOString(),
      keyId,
      contentHash: await computeReplicaContentHash(segment),
    };
    const signature = await signer.signWithServerKey(buildReplicaStatement(header));
    const bundle = { ...header, signature, events: segment.events, tasks: segment.tasks };

    // Tự kiểm gói bằng ĐÚNG phép kiểm follower sẽ chạy trước khi đưa đi. Chuỗi hash trong database đã
    // đứt (có dòng bị sửa) thì không đưa lên: follower sẽ từ chối, và bản sao bên ngoài phải là bản sạch.
    const selfCheck = await verifyReplicaBundle(bundle);
    if (!selfCheck.ok) {
      return {
        published: false,
        reason: 'REPLICA_LOG_BROKEN',
        message: `Không đóng gói dòng #${header.fromEventId} tới #${header.lastEventId}: ${selfCheck.message}`,
      };
    }

    // Đưa lên đúng các byte của JSON chuẩn: ai tải về rồi canonicalJson lại cũng ra đúng các byte này.
    const bytes = new TextEncoder().encode(canonicalJson(bundle));
    const cid = await ipfs.addAndPin(bytes);
    // Ghi sổ SAU khi IPFS đã nhận. Ghi sổ lỗi thì gói nằm thừa trên IPFS, không ai trỏ tới, lượt sau
    // đóng lại đoạn đó thành gói mới (createdAt khác nên CID khác): không hỏng gì.
    const record = {
      seq: header.seq,
      cid,
      fromEventId: header.fromEventId,
      lastEventId: header.lastEventId,
      eventCount: header.eventCount,
      lastEntryHash: header.lastEntryHash,
      bundleSha256: await sha256Hex(bytes),
      sizeBytes: bytes.length,
      createdAt: header.createdAt,
    };
    await replicas.insertBundle(record);
    return {
      published: true,
      bundle: record,
      message: `Đã đưa gói số ${record.seq} lên IPFS: dòng #${record.fromEventId} tới #${record.lastEventId}, ${record.sizeBytes} byte.`,
    };
  }

  async function publishUntilCaughtUp() {
    const publishedBundles = [];
    let lastResult = null;
    for (let round = 0; round < MAX_BUNDLES_PER_RUN; round++) {
      lastResult = await publishOneBundle();
      if (!lastResult.published) break;
      publishedBundles.push(lastResult.bundle);
    }
    if (publishedBundles.length === 0) return lastResult; // không có gì mới, REPLICA_FORK hay LOG_BROKEN

    const oldest = publishedBundles[0];
    const newest = publishedBundles.at(-1);
    let message = `Đã đưa ${publishedBundles.length} gói lên IPFS (số ${oldest.seq} tới ${newest.seq}), tới dòng #${newest.lastEventId}.`;
    if (lastResult.published) message += ' Còn dòng mới, lượt sau đóng tiếp.';
    // Dừng giữa chừng vì REPLICA_FORK hay REPLICA_LOG_BROKEN: các gói trước đã lên bình thường, vẫn phải báo
    const stoppedBy = !lastResult.published && lastResult.reason !== 'NOTHING_NEW' ? lastResult : null;
    return { published: true, bundles: publishedBundles, stoppedBy, message };
  }

  /** Đóng gói các dòng nhật ký mới (nếu có) cho tới khi đuổi kịp đầu chuỗi. */
  function publishNow() {
    if (!runningPublish) {
      runningPublish = publishUntilCaughtUp().finally(() => {
        runningPublish = null;
      });
    }
    return runningPublish;
  }

  /**
   * Tình trạng bản sao cho trang quản trị: node IPFS, gói mới nhất, còn bao nhiêu dòng chưa đóng gói.
   * IPFS tắt thì vẫn trả sổ gói (đọc từ MySQL), chỉ phần node báo không gọi được.
   */
  async function getStatus() {
    const [chainHead, bundles] = await Promise.all([
      taskEvents.readChainHeadSnapshot(),
      replicas.listRecentBundles(LIST_LIMIT),
    ]);
    let node;
    try {
      node = { available: true, ...(await ipfs.getNodeStatus()) };
    } catch (error) {
      node = { available: false, message: error.message };
    }
    const latest = bundles[0] ?? null;
    return {
      node,
      bundles,
      chainHead,
      eventsNotReplicated: chainHead.eventCount - (latest?.eventCount ?? 0),
    };
  }

  /**
   * Gói mới nhất cho follower: chỉ số thứ tự, CID và dòng cuối, không có nội dung (nội dung follower tự
   * kéo qua IPFS). Kèm mã node IPFS để follower biết nối vào đâu; IPFS tắt thì để null.
   */
  async function getHead() {
    const latest = await replicas.readLatestBundle();
    let peerId = null;
    try {
      peerId = (await ipfs.getNodeStatus()).peerId;
    } catch {
      // Follower vẫn dùng được head; nó chỉ không kéo được gói tới khi IPFS chạy lại
    }
    return {
      head: latest && {
        seq: latest.seq,
        cid: latest.cid,
        lastEventId: latest.lastEventId,
        lastEntryHash: latest.lastEntryHash,
      },
      ipfsPeerId: peerId,
    };
  }

  return { publishNow, getStatus, getHead };
}
