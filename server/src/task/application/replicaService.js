// Use case BẢN SAO IPFS (A GĐ1 bản sao): đóng đoạn nhật ký mới thành gói, ký, đưa lên IPFS, ghi sổ.
// Nhận phụ thuộc qua makeReplicaService(deps) như các use case khác: không biết MySQL hay kubo, test
// được bằng port giả.
//
// Một gói (xem shared/src/replicaBundle.js):
//   phần đầu: seq, prevCid, fromEventId, lastEventId, eventCount, prevEntryHash, lastEntryHash,
//             createdAt, keyId, contentHash, signature (khóa ký biên nhận của server, GĐ7)
//   nội dung: events (các dòng nhật ký), tasks (ảnh chụp nhiệm vụ liên quan, vẫn ở dạng bản mã),
//             users, retiredKeys (phần CÔNG KHAI của những người có mặt trong đoạn, A GĐ2),
//             files (CID của từng file đính kèm bản mã, đưa lên IPFS riêng từng file, A GĐ2)
import { createHash } from 'node:crypto';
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

const sha256Of = bytes => '0x' + createHash('sha256').update(bytes).digest('hex');

/** Date -> chuỗi ISO trong một dòng (danh bạ chạy chung tiến trình trả Date, chạy tách trả sẵn chuỗi). */
const plainRow = row =>
  Object.fromEntries(
    Object.entries(row).map(([column, value]) => [
      column,
      value instanceof Date ? value.toISOString() : value,
    ]),
  );

/** Mọi tài khoản có mặt trong đoạn: người làm, Lãnh đạo, người nộp, thành viên, người gửi file... */
function userIdsInSegment(segment) {
  const userIds = new Set(segment.events.map(event => event.actorId));
  for (const snapshot of segment.tasks) {
    userIds.add(snapshot.task.leader_id).add(snapshot.task.submitter_id);
    for (const member of snapshot.members) userIds.add(member.user_id);
    for (const feedback of snapshot.feedbacks) userIds.add(feedback.user_id);
    for (const submission of snapshot.submissions) userIds.add(submission.submitter_id);
    for (const attachment of snapshot.attachments) userIds.add(attachment.owner_id);
  }
  return [...userIds].sort();
}

/**
 * @param {object} deps
 * @param {object} deps.replicas  infra/mysql/replicaRepository.js
 * @param {object} deps.ipfs      infra/ipfs/ipfsClient.js
 * @param {object} deps.signer    infra/security/serverSigningKey.js
 * @param {object} deps.taskEvents  infra/mysql/taskEventRepository.js (đầu chuỗi, cho trang quản trị)
 * @param {object} deps.directory   port UserDirectory (findReplicaProfiles)
 * @param {object} deps.files       port FileStorage (read)
 * @param {number} deps.maxEventsPerBundle
 */
export function makeReplicaService({
  replicas,
  ipfs,
  signer,
  taskEvents,
  directory,
  files,
  maxEventsPerBundle,
}) {
  // Lượt đóng gói đang chạy (nếu có). Job định kỳ và nút "Đóng gói ngay" có thể chạy cùng lúc; cả hai
  // cùng đọc gói mới nhất rồi cùng ghi gói số tiếp theo thì lượt sau lỗi khóa chính. Người đến sau đợi
  // và nhận chung kết quả của lượt đang chạy (giống anchorNow của ledger).
  let runningPublish = null;

  /**
   * Đưa từng file đính kèm (bản mã) của các nhiệm vụ trong đoạn lên IPFS, mỗi file một CID.
   * - Cùng nội dung thì cùng CID: file đã đưa lên ở gói trước được IPFS nhận lại mà không tốn chỗ.
   * - File trên đĩa không còn, hay SHA-256 không khớp SHA-256 server ghi lúc nhận file: KHÔNG đưa lên
   *   (bản sao phải là bản sạch), ghi rõ trạng thái để Quản trị viên và follower thấy.
   */
  async function replicateFiles(segment) {
    const fileEntries = [];
    for (const attachment of segment.tasks.flatMap(snapshot => snapshot.attachments)) {
      const entry = {
        attachmentId: attachment.id,
        sha256: attachment.sha256,
        sizeBytes: attachment.size_bytes,
        status: 'OK',
        cid: null,
      };
      let bytes = null;
      try {
        bytes = await files.read(attachment.storage_key);
      } catch {
        entry.status = 'MISSING';
      }
      if (bytes && sha256Of(bytes) !== attachment.sha256.toLowerCase()) entry.status = 'HASH_MISMATCH';
      if (entry.status === 'OK') entry.cid = await ipfs.addAndPin(bytes);
      fileEntries.push(entry);
    }
    return fileEntries;
  }

  async function publishOneBundle() {
    const latestBundle = await replicas.readLatestBundle();
    const segment = await replicas.readSegmentAfter(latestBundle?.lastEventId ?? 0, maxEventsPerBundle);
    const plan = planReplicaBundle(latestBundle, segment);
    if (!plan.shouldPublish) return { published: false, reason: plan.reason, message: plan.message };

    const { userRows, retiredRows } = await directory.findReplicaProfiles(userIdsInSegment(segment));
    const content = {
      events: segment.events,
      tasks: segment.tasks,
      users: userRows.map(plainRow),
      retiredKeys: retiredRows.map(plainRow),
      files: await replicateFiles(segment),
    };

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
      contentHash: await computeReplicaContentHash({ v: REPLICA_BUNDLE_VERSION, ...content }),
    };
    const signature = await signer.signWithServerKey(buildReplicaStatement(header));
    const bundle = { ...header, signature, ...content };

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
      // File mất hay bị sửa trên đĩa: gói vẫn đưa lên (nhật ký quan trọng hơn), nhưng phải báo ra
      fileProblems: content.files.filter(file => file.status !== 'OK'),
      message: `Đã đưa gói số ${record.seq} lên IPFS: dòng #${record.fromEventId} tới #${record.lastEventId}, ${record.sizeBytes} byte.`,
    };
  }

  async function publishUntilCaughtUp() {
    const publishedBundles = [];
    const fileProblems = [];
    let lastResult = null;
    for (let round = 0; round < MAX_BUNDLES_PER_RUN; round++) {
      lastResult = await publishOneBundle();
      if (!lastResult.published) break;
      publishedBundles.push(lastResult.bundle);
      fileProblems.push(...lastResult.fileProblems);
    }
    if (publishedBundles.length === 0) return lastResult; // không có gì mới, REPLICA_FORK hay LOG_BROKEN

    const oldest = publishedBundles[0];
    const newest = publishedBundles.at(-1);
    let message = `Đã đưa ${publishedBundles.length} gói lên IPFS (số ${oldest.seq} tới ${newest.seq}), tới dòng #${newest.lastEventId}.`;
    if (lastResult.published) message += ' Còn dòng mới, lượt sau đóng tiếp.';
    // Dừng giữa chừng vì REPLICA_FORK hay REPLICA_LOG_BROKEN: các gói trước đã lên bình thường, vẫn phải báo
    const stoppedBy = !lastResult.published && lastResult.reason !== 'NOTHING_NEW' ? lastResult : null;
    return { published: true, bundles: publishedBundles, stoppedBy, fileProblems, message };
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
