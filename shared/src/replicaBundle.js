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

export const REPLICA_BUNDLE_KIND = 'taskledger.replica-bundle';
export const REPLICA_BUNDLE_VERSION = 1;

/**
 * Hash phần NỘI DUNG của gói (các dòng nhật ký và ảnh chụp nhiệm vụ). Chữ ký server ký lên hash này
 * thay vì ký cả gói, để câu được ký ngắn và dựng lại được dễ.
 * @returns {Promise<string>} "0x" + 64 ký tự hex
 */
export function computeReplicaContentHash({ events, tasks }) {
  return sha256Hex(canonicalJson({ events, tasks }));
}

/**
 * Câu được ký của một gói: phần đầu gói (số thứ tự, móc nối, đoạn nhật ký) kèm hash nội dung.
 * purpose khác biên nhận và mốc neo, nên không lấy chữ ký của tờ này dán sang tờ kia được.
 * @returns {string}
 */
export function buildReplicaStatement({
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
    v: REPLICA_BUNDLE_VERSION,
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
  return Object.fromEntries(
    Object.entries(bundle).filter(([field]) => field !== 'events' && field !== 'tasks'),
  );
}

const fail = (reason, message) => ({ ok: false, reason, message });

/**
 * Kiểm MỘT gói tự nó có đúng không (chưa so với gói trước):
 *   - đúng loại, đúng phiên bản, có ít nhất một dòng nhật ký;
 *   - id các dòng tăng dần, khớp fromEventId và lastEventId ghi ở đầu gói;
 *   - dòng đầu móc vào prevEntryHash, mỗi dòng sau móc vào dòng ngay trước (prev_hash);
 *   - entry_hash tính lại từ nội dung từng dòng khớp với entry_hash ghi trong gói (GĐ5);
 *   - lastEntryHash khớp dòng cuối, contentHash khớp nội dung.
 * id có thể nhảy cóc (MySQL bỏ số khi transaction rollback), nên KHÔNG đòi id liên tiếp: thứ tự và
 * tính liền mạch đã do prev_hash giữ.
 *
 * @returns {Promise<{ ok: true } | { ok: false, reason: string, message: string }>}
 */
export async function verifyReplicaBundle(bundle) {
  if (bundle?.kind !== REPLICA_BUNDLE_KIND || bundle?.v !== REPLICA_BUNDLE_VERSION) {
    return fail('BAD_FORMAT', 'Không phải gói bản sao TaskLedger, hoặc sai phiên bản.');
  }
  const { events, tasks } = bundle;
  if (!Array.isArray(events) || events.length === 0 || !Array.isArray(tasks)) {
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
