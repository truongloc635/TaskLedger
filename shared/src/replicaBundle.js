// GÓI BẢN SAO của nhật ký nhiệm vụ trên IPFS (A GĐ1 bản sao phi tập trung).
//
// Vấn đề còn lại sau GĐ5-GĐ7 và chain: các lớp đó chỉ PHÁT HIỆN được việc sửa lịch sử. Ai nắm cả máy
// chủ mà xóa trắng database (và chain chạy trên chính máy đó) thì dữ liệu mất hẳn, không lấy lại được.
//
// Cách vá: định kỳ server đóng một đoạn nhật ký mới (kèm ảnh chụp các nhiệm vụ liên quan, vẫn ở dạng
// BẢN MÃ) thành một "gói", đưa lên IPFS. IPFS đặt tên gói bằng CID = hash nội dung, nên không ai tráo
// được nội dung mà giữ nguyên tên. Một node của BÊN KHÁC (follower, scripts/replica-follow.mjs) kéo gói
// về, TỰ KIỂM bằng các hàm trong file này, rồi ghim lại. Follower chỉ ghim thêm, không bao giờ gỡ:
// server không ra lệnh được cho nó.
//
// Các gói móc vào nhau như chuỗi hash: gói sau ghi CID của gói trước (prevCid) và entry_hash dòng cuối
// của gói trước (prevEntryHash). Chỉ cần biết gói mới nhất là lần ngược được về gói đầu tiên.
//
// File này dùng chung cho server (dựng gói), follower và công cụ khôi phục (kiểm gói): hai bên phải
// dựng ra cùng một câu được ký, cùng một hash nội dung.
import { canonicalJson } from './canonicalJson.js';
import { sha256Hex, ZERO_HASH } from './hash.js';
import { computeTaskEventHash } from './auditChain.js';
import { serverKeyIdFor } from './serverReceipts.js';
import { buildActionStatement } from './actionSignature.js';

export const REPLICA_BUNDLE_KIND = 'taskledger.replica-bundle';
// v1 (GĐ1): events, tasks. v2 (GĐ2): thêm users, retiredKeys (phần công khai của tài khoản) và files
// (CID của từng file đính kèm). Follower và công cụ khôi phục vẫn đọc được gói v1 đã có.
export const REPLICA_BUNDLE_VERSION = 2;
const CONTENT_FIELDS_BY_VERSION = {
  1: ['events', 'tasks'],
  2: ['events', 'tasks', 'users', 'retiredKeys', 'files'],
};
const ALL_CONTENT_FIELDS = new Set(CONTENT_FIELDS_BY_VERSION[REPLICA_BUNDLE_VERSION]);

/**
 * Hash phần NỘI DUNG của gói (nhật ký, ảnh chụp nhiệm vụ, tài khoản, danh sách file). Chữ ký server ký
 * lên hash này thay vì ký cả gói, để câu được ký ngắn và dựng lại được dễ.
 * @param {object} bundle  gói (hoặc chỉ phần nội dung); v mặc định là phiên bản hiện tại
 * @returns {Promise<string>} "0x" + 64 ký tự hex
 */
export function computeReplicaContentHash(bundle) {
  const fields = CONTENT_FIELDS_BY_VERSION[bundle.v ?? REPLICA_BUNDLE_VERSION];
  return sha256Hex(canonicalJson(Object.fromEntries(fields.map(field => [field, bundle[field]]))));
}

/**
 * Câu được ký của một gói: phần đầu gói (số thứ tự, móc nối, đoạn nhật ký) kèm hash nội dung.
 * purpose khác biên nhận và mốc neo, nên không lấy chữ ký của tờ này dán sang tờ kia được.
 * @returns {string}
 */
export function buildReplicaStatement({
  v = REPLICA_BUNDLE_VERSION,
  seq,
  prevCid,
  fromEventId,
  lastEventId,
  eventCount,
  prevEntryHash,
  lastEntryHash,
  contentHash,
  createdAt,
  keyId,
}) {
  return canonicalJson({
    purpose: REPLICA_BUNDLE_KIND,
    v: Number(v),
    seq: Number(seq),
    prevCid: prevCid ?? null,
    fromEventId: Number(fromEventId),
    lastEventId: Number(lastEventId),
    eventCount: Number(eventCount),
    prevEntryHash: prevEntryHash.toLowerCase(),
    lastEntryHash: lastEntryHash.toLowerCase(),
    contentHash: contentHash.toLowerCase(),
    createdAt: new Date(createdAt).toISOString(),
    keyId: keyId.toLowerCase(),
  });
}

/** Phần đầu gói: mọi trường trừ nội dung. Follower lưu phần này để nối với gói sau. */
export function replicaHeaderOf(bundle) {
  return Object.fromEntries(Object.entries(bundle).filter(([field]) => !ALL_CONTENT_FIELDS.has(field)));
}

const fail = (reason, message) => ({ ok: false, reason, message });

/**
 * Kiểm MỘT gói tự nó có đúng không (chưa so với gói trước):
 *   - đúng loại, đúng phiên bản, có ít nhất một dòng nhật ký;
 *   - id các dòng tăng dần, khớp fromEventId và lastEventId ghi ở đầu gói;
 *   - dòng đầu móc vào prevEntryHash, mỗi dòng sau móc vào dòng ngay trước (prev_hash);
 *   - entry_hash tính lại từ nội dung từng dòng khớp với entry_hash ghi trong gói (GĐ5);
 *   - lastEntryHash khớp dòng cuối, contentHash khớp nội dung;
 *   - (v2) mỗi file đính kèm trong ảnh chụp nhiệm vụ có đúng một mục trong files, cùng SHA-256.
 * id có thể nhảy cóc (MySQL bỏ số khi transaction rollback), nên KHÔNG đòi id liên tiếp: thứ tự và
 * tính liền mạch đã do prev_hash giữ.
 *
 * @returns {Promise<{ ok: true } | { ok: false, reason: string, message: string }>}
 */
export async function verifyReplicaBundle(bundle) {
  if (bundle?.kind !== REPLICA_BUNDLE_KIND || !CONTENT_FIELDS_BY_VERSION[bundle?.v]) {
    return fail('BAD_FORMAT', 'Không phải gói bản sao TaskLedger, hoặc sai phiên bản.');
  }
  if (!CONTENT_FIELDS_BY_VERSION[bundle.v].every(field => Array.isArray(bundle[field]))) {
    return fail('BAD_FORMAT', 'Gói thiếu một phần nội dung.');
  }
  const { events } = bundle;
  if (events.length === 0) {
    return fail('BAD_FORMAT', 'Gói không có dòng nhật ký nào.');
  }
  if (events[0].id !== bundle.fromEventId || events.at(-1).id !== bundle.lastEventId) {
    return fail('BAD_RANGE', 'fromEventId, lastEventId ở đầu gói không khớp các dòng bên trong.');
  }

  let expectedPrevHash = bundle.prevEntryHash.toLowerCase();
  let previousId = 0;
  for (const event of events) {
    if (!(event.id > previousId)) {
      return fail('BAD_RANGE', `Dòng #${event.id}: id không tăng dần.`);
    }
    if (event.prevHash.toLowerCase() !== expectedPrevHash) {
      return fail('CHAIN_BROKEN', `Dòng #${event.id}: prev_hash không móc vào dòng ngay trước.`);
    }
    const recomputedHash = await computeTaskEventHash(event);
    if (recomputedHash !== event.entryHash.toLowerCase()) {
      return fail('EVENT_TAMPERED', `Dòng #${event.id}: entry_hash không khớp nội dung.`);
    }
    expectedPrevHash = recomputedHash;
    previousId = event.id;
  }
  if (expectedPrevHash !== bundle.lastEntryHash.toLowerCase()) {
    return fail('CHAIN_BROKEN', 'lastEntryHash ở đầu gói không khớp dòng cuối.');
  }
  if ((await computeReplicaContentHash(bundle)) !== bundle.contentHash.toLowerCase()) {
    return fail('CONTENT_TAMPERED', 'contentHash không khớp nội dung gói.');
  }
  if (bundle.v >= 2) return verifyFileList(bundle);
  return { ok: true };
}

/**
 * (v2) Danh sách files phải khớp các file đính kèm trong ảnh chụp nhiệm vụ: mỗi file một mục, cùng
 * SHA-256; mục nào có trên IPFS (status OK) thì phải có CID. Không khớp nghĩa là server bỏ sót hoặc
 * khai sai file, follower không biết phải giữ file nào.
 */
function verifyFileList(bundle) {
  const fileById = new Map(bundle.files.map(file => [file.attachmentId, file]));
  if (fileById.size !== bundle.files.length) return fail('BAD_FILES', 'Một file được kê hai lần.');
  const attachmentRows = bundle.tasks.flatMap(snapshot => snapshot.attachments);
  if (attachmentRows.length !== bundle.files.length) {
    return fail('BAD_FILES', 'Số file kê trong gói khác số file đính kèm của các nhiệm vụ.');
  }
  for (const attachmentRow of attachmentRows) {
    const file = fileById.get(attachmentRow.id);
    if (!file || file.sha256.toLowerCase() !== attachmentRow.sha256.toLowerCase()) {
      return fail('BAD_FILES', `File ${attachmentRow.id}: không có trong danh sách hoặc sai SHA-256.`);
    }
    if (file.status === 'OK' && typeof file.cid !== 'string') {
      return fail('BAD_FILES', `File ${attachmentRow.id}: thiếu CID.`);
    }
  }
  return { ok: true };
}

/**
 * Gói `next` có nối tiếp đúng gói `previous` (phần đầu gói follower đang giữ) không.
 * previous = null nghĩa là follower chưa có gói nào: gói phải là gói số 1, móc vào đầu chuỗi (32 byte 0).
 *
 * Đây là chỗ bắt việc VIẾT LẠI LỊCH SỬ: kẻ nắm server sửa nhật ký cũ rồi đóng gói lại thì gói mới hoặc
 * không trỏ vào gói follower đang giữ (prevCid), hoặc dòng đầu của nó không móc vào dòng cuối follower
 * đã nhận (prevEntryHash). Follower từ chối, và giữ nguyên các gói cũ làm bằng chứng.
 *
 * @param {{ seq: number, cid: string, lastEventId: number, lastEntryHash: string } | null} previous
 * @param {object} next  gói mới (đã qua verifyReplicaBundle)
 */
export function verifyReplicaContinuation(previous, next) {
  if (!previous) {
    if (next.seq !== 1 || next.prevCid !== null || next.prevEntryHash.toLowerCase() !== ZERO_HASH) {
      return fail('NOT_FIRST', 'Gói đầu tiên phải là gói số 1 và móc vào đầu chuỗi nhật ký.');
    }
    return { ok: true };
  }
  if (next.seq !== previous.seq + 1) {
    return fail(
      'BAD_SEQ',
      `Sau gói số ${previous.seq} phải là gói số ${previous.seq + 1}, nhận được ${next.seq}.`,
    );
  }
  if (next.prevCid !== previous.cid) {
    return fail(
      'FORK',
      `Gói số ${next.seq} không trỏ vào gói số ${previous.seq} đang giữ: lịch sử đã rẽ nhánh.`,
    );
  }
  if (next.prevEntryHash.toLowerCase() !== previous.lastEntryHash.toLowerCase()) {
    return fail(
      'FORK',
      `Gói số ${next.seq} không móc vào dòng #${previous.lastEventId} đã nhận: lịch sử trước đó đã bị viết lại.`,
    );
  }
  if (!(next.fromEventId > previous.lastEventId)) {
    return fail('BAD_RANGE', `Gói số ${next.seq} lặp lại các dòng đã có trong gói trước.`);
  }
  return { ok: true };
}

/** Base64 -> bytes, chạy được cả trên Node lẫn trình duyệt. */
function base64ToBytes(base64) {
  return Uint8Array.from(atob(base64), character => character.charCodeAt(0));
}

/**
 * Kiểm chữ ký server trên gói bằng khóa công khai (JWK) mà follower đã ghi nhớ.
 * Kiểm cả keyId: gói ký bằng khóa khác khóa đã ghi nhớ thì coi như không hợp lệ.
 * @returns {Promise<boolean>}
 */
export async function isReplicaSignedBy(bundle, publicKeyJwk) {
  if ((await serverKeyIdFor(publicKeyJwk)) !== String(bundle.keyId).toLowerCase()) return false;
  try {
    const { crv, kty, x, y } = publicKeyJwk;
    const publicKey = await globalThis.crypto.subtle.importKey(
      'jwk',
      { crv, kty, x, y },
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    );
    return await globalThis.crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      publicKey,
      base64ToBytes(bundle.signature),
      new TextEncoder().encode(buildReplicaStatement(bundle)),
    );
  } catch {
    return false; // chữ ký hay khóa sai định dạng
  }
}

// ---------- (v2) chữ ký của người dùng trên từng hành động ----------

/**
 * Khóa ký CÒN HIỆU LỰC của một người lúc ghi một dòng nhật ký, tính từ phần tài khoản trong gói. Cùng
 * luật với server/src/task/domain/signingKeys.js: khóa đã thôi dùng SỚM NHẤT sau thời điểm ghi dòng, không
 * có thì khóa hiện tại.
 * @returns {object|null} JWK, hoặc null nếu gói không có tài khoản đó (tài khoản đã bị xóa)
 */
export function replicaSigningKeyAt(bundle, userId, createdAt) {
  const user = bundle.users.find(candidate => candidate.id === userId);
  const retiredAfter = bundle.retiredKeys
    .filter(retiredKey => retiredKey.user_id === userId)
    .sort((left, right) => new Date(left.retired_at) - new Date(right.retired_at))
    .find(retiredKey => new Date(retiredKey.retired_at) > new Date(createdAt));
  return retiredAfter?.signing_public_key ?? user?.signing_public_key ?? null;
}

async function isActionSignedBy(event, publicKeyJwk) {
  try {
    const { crv, kty, x, y } = publicKeyJwk;
    const publicKey = await globalThis.crypto.subtle.importKey(
      'jwk',
      { crv, kty, x, y },
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    );
    return await globalThis.crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      publicKey,
      base64ToBytes(event.signature),
      new TextEncoder().encode(buildActionStatement(event)),
    );
  } catch {
    return false;
  }
}

/**
 * Kiểm chữ ký người làm trên mọi dòng nhật ký có chữ ký (GĐ6), bằng khóa ký trong chính gói.
 * - Dòng không có chữ ký (ghi trước GĐ6) hay người làm không còn tài khoản: không kiểm được, chỉ đếm.
 * - Có khóa mà chữ ký sai: server (hay kẻ chiếm server) đã tự ghi hành động dưới tên người khác.
 * Gói v1 không có tài khoản nên không kiểm được dòng nào.
 * @returns {Promise<{ ok: boolean, verified: number, unverifiable: number, reason?: string, message?: string }>}
 */
export async function verifyReplicaUserSignatures(bundle) {
  let verified = 0;
  let unverifiable = 0;
  for (const event of bundle.events) {
    const signingKey =
      bundle.v >= 2 && event.signature ? replicaSigningKeyAt(bundle, event.actorId, event.createdAt) : null;
    if (!signingKey) {
      unverifiable++;
      continue;
    }
    if (!(await isActionSignedBy(event, signingKey))) {
      return {
        ok: false,
        verified,
        unverifiable,
        reason: 'BAD_USER_SIGNATURE',
        message: `Dòng #${event.id}: chữ ký không phải của người làm ${event.actorId}.`,
      };
    }
    verified++;
  }
  return { ok: true, verified, unverifiable };
}

/**
 * Khóa ký của từng người phải NỐI TIẾP giữa các gói (tin lần đầu, như khóa server). Follower ghi nhớ
 * mã khóa ký hiện tại của mỗi người ở lần đầu thấy. Gói sau báo người đó có khóa khác thì chỉ hợp lệ
 * khi khóa cũ nằm trong danh sách khóa đã thôi dùng của người đó (Quản trị viên cấp lại khóa, GĐ10).
 *
 * Vì sao cần: không có phép kiểm này thì kẻ chiếm server tự sinh khóa mới cho một người, khai trong gói
 * là khóa của người đó, rồi ký hành động giả: chữ ký vẫn "đúng" với khóa trong gói.
 *
 * @param {Record<string, string>} knownKeyIds  userId -> mã khóa ký (serverKeyIdFor của JWK) đã ghi nhớ
 * @returns {Promise<{ ok: true, knownKeyIds: Record<string, string> } | { ok: false, reason: string, message: string }>}
 */
export async function checkReplicaUserKeys(knownKeyIds, bundle) {
  const updated = { ...knownKeyIds };
  if (bundle.v < 2) return { ok: true, knownKeyIds: updated };
  for (const user of bundle.users) {
    if (!user.signing_public_key) continue;
    const currentKeyId = await serverKeyIdFor(user.signing_public_key);
    const knownKeyId = updated[user.id];
    if (knownKeyId && knownKeyId !== currentKeyId) {
      const retiredKeyIds = await Promise.all(
        bundle.retiredKeys
          .filter(retiredKey => retiredKey.user_id === user.id && retiredKey.signing_public_key)
          .map(retiredKey => serverKeyIdFor(retiredKey.signing_public_key)),
      );
      if (!retiredKeyIds.includes(knownKeyId)) {
        return {
          ok: false,
          reason: 'USER_KEY_SWAPPED',
          message: `Khóa ký của ${user.username} (${user.id}) bị đổi mà khóa cũ không có trong danh sách khóa đã thôi dùng.`,
        };
      }
    }
    updated[user.id] = currentKeyId;
  }
  return { ok: true, knownKeyIds: updated };
}
