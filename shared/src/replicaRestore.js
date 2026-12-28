// KHÔI PHỤC từ các gói bản sao (A GĐ3 bản sao): phần THUẦN, không biết MySQL hay IPFS.
//   - verifyReplicaSequence: kiểm CẢ chuỗi gói từ gói số 1, đúng các phép kiểm follower đã làm lúc nhận.
//     Kiểm lại lúc khôi phục vì gói có thể được lấy từ một node khác follower (node đã ghim lại), và
//     vì database sắp dựng lại phải là bản sạch.
//   - mergeReplicaBundles: gộp các gói thành dữ liệu cần ghi vào database mới. Nhật ký thì nối liền;
//     nhiệm vụ, tài khoản, file thì ảnh chụp ở gói MỚI NHẤT có mặt đè lên ảnh cũ (mỗi lần đổi trạng
//     thái đều sinh một dòng nhật ký, nên gói mới nhất chứa trạng thái mới nhất của nhiệm vụ đó).
// Script dùng: server/scripts/replica-restore.js.
import {
  verifyReplicaBundle,
  verifyReplicaContinuation,
  isReplicaSignedBy,
  verifyReplicaUserSignatures,
  checkReplicaUserKeys,
  replicaHeaderOf,
} from './replicaBundle.js';

/**
 * @param {Array<{ cid: string, bundle: object }>} items  các gói theo thứ tự, gói số 1 trước
 * @param {{ serverPublicKey?: object|null }} options  khóa server đã ghi nhớ (từ file trạng thái của
 *        follower). Không có thì bỏ qua phép kiểm chữ ký server và báo rõ trong kết quả.
 * @returns {Promise<{ ok: true, bundleCount: number, verifiedSignatures: number, unverifiableSignatures: number, serverSignatureChecked: boolean }
 *                  | { ok: false, seq: number|null, cid: string, reason: string, message: string }>}
 */
export async function verifyReplicaSequence(items, { serverPublicKey = null } = {}) {
  let previous = null;
  let knownKeyIds = {};
  let verifiedSignatures = 0;
  let unverifiableSignatures = 0;
  const failAt = ({ cid, bundle }, reason, message) => ({
    ok: false,
    seq: bundle?.seq ?? null,
    cid,
    reason,
    message,
  });

  for (const item of items) {
    const { cid, bundle } = item;
    const selfCheck = await verifyReplicaBundle(bundle);
    if (!selfCheck.ok) return failAt(item, selfCheck.reason, selfCheck.message);
    if (serverPublicKey && !(await isReplicaSignedBy(bundle, serverPublicKey))) {
      return failAt(item, 'BAD_SIGNATURE', `Gói số ${bundle.seq} không ký bằng khóa server đã ghi nhớ.`);
    }
    const continuation = verifyReplicaContinuation(previous, bundle);
    if (!continuation.ok) return failAt(item, continuation.reason, continuation.message);
    const userSignatures = await verifyReplicaUserSignatures(bundle);
    if (!userSignatures.ok) return failAt(item, userSignatures.reason, userSignatures.message);
    const userKeys = await checkReplicaUserKeys(knownKeyIds, bundle);
    if (!userKeys.ok) return failAt(item, userKeys.reason, userKeys.message);

    knownKeyIds = userKeys.knownKeyIds;
    verifiedSignatures += userSignatures.verified;
    unverifiableSignatures += userSignatures.unverifiable;
    previous = { ...replicaHeaderOf(bundle), cid };
  }
  return {
    ok: true,
    bundleCount: items.length,
    verifiedSignatures,
    unverifiableSignatures,
    serverSignatureChecked: Boolean(serverPublicKey),
  };
}

/**
 * Gộp các gói (đã qua verifyReplicaSequence, theo thứ tự) thành dữ liệu cần ghi.
 * @param {Array<{ cid: string, bundle: object }>} items
 * @returns {{ events: object[], tasks: object[], users: object[], retiredKeys: object[], files: object[],
 *             bundles: Array<{ cid: string, header: object }> }}
 */
export function mergeReplicaBundles(items) {
  const events = [];
  const taskById = new Map();
  const userById = new Map();
  const retiredKeyById = new Map();
  const fileByAttachmentId = new Map();
  for (const { bundle } of items) {
    events.push(...bundle.events);
    // Map.set đè giá trị cũ: gói sau (mới hơn) thắng
    for (const snapshot of bundle.tasks) taskById.set(snapshot.task.id, snapshot);
    for (const user of bundle.users ?? []) userById.set(user.id, user);
    for (const retiredKey of bundle.retiredKeys ?? []) retiredKeyById.set(retiredKey.id, retiredKey);
    for (const file of bundle.files ?? []) fileByAttachmentId.set(file.attachmentId, file);
  }
  return {
    events,
    tasks: [...taskById.values()],
    users: [...userById.values()],
    retiredKeys: [...retiredKeyById.values()],
    files: [...fileByAttachmentId.values()],
    bundles: items.map(({ cid, bundle }) => ({ cid, header: replicaHeaderOf(bundle) })),
  };
}
