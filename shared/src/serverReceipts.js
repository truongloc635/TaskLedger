// BIÊN NHẬN và MỐC NEO do server ký (A GĐ7). Dùng chung: server dựng câu rồi ký bằng khóa ký của
// server; trình duyệt (hay công cụ kiểm độc lập) dựng LẠI đúng câu đó rồi kiểm chữ ký.
//
// Vì sao cần, khi đã có chuỗi hash (GĐ5) và chữ ký người dùng (GĐ6):
//   Chuỗi hash nằm TRONG database. Người có quyền root đủ kiên nhẫn có thể sửa một dòng cũ rồi tính
//   lại entry_hash của mọi dòng sau nó: chuỗi mới vẫn liền mạch, phép kiểm GĐ5 vẫn báo "ok". Muốn
//   phát hiện thì phải có một bản sao của hash nằm NGOÀI database, ở chỗ root không với tới:
//     - Biên nhận: mỗi hành động xong, server trả cho người làm một tờ "đã ghi dòng số N, entry_hash
//       là H", có chữ ký server. Người dùng giữ (trình duyệt lưu, hoặc tải file về). Sau này dòng N
//       có hash khác H là có người đã viết lại lịch sử, và người dùng cầm tờ biên nhận có chữ ký để
//       chứng minh.
//     - Mốc neo: Quản trị viên định kỳ xuất "đầu chuỗi lúc này là dòng N, hash H" ra file, cất ở nơi
//       khác (USB, máy khác, in ra giấy). Vì mỗi entry_hash móc vào hash trước nó, khớp được dòng N thì
//       mọi dòng từ 1 tới N đều chưa bị đổi.
//   Chữ ký của server trên biên nhận và mốc neo để không ai tự bịa ra một tờ biên nhận giả rồi vu cho
//   hệ thống đã sửa dữ liệu.
//
// Thuật toán: ECDSA P-256, SHA-256, chữ ký IEEE P1363 (64 byte, Base64): giống chữ ký người dùng GĐ6,
// để trình duyệt kiểm bằng Web Crypto không cần thư viện ngoài.
import { canonicalJson } from './canonicalJson.js';
import { sha256Hex } from './hash.js';

/**
 * Mã khóa của server: SHA-256 của khóa công khai (JWK chuẩn hóa). Ghi kèm trong mọi biên nhận và mốc
 * neo để biết tờ đó ký bằng khóa nào; trình duyệt tự tính lại để chắc mã này đúng là của khóa đó.
 */
export function serverKeyIdFor(publicKeyJwk) {
  const { crv, kty, x, y } = publicKeyJwk;
  return sha256Hex(canonicalJson({ crv, kty, x, y }));
}

/**
 * Câu được ký của một biên nhận. Chỉ lấy đúng các trường đã biết (bỏ `signature` và trường lạ) để hai
 * bên luôn dựng ra cùng một câu.
 * @returns {string}
 */
export function buildEventReceiptStatement({
  eventId,
  taskId,
  action,
  actorId,
  dataHash,
  entryHash,
  createdAt,
  keyId,
}) {
  return canonicalJson({
    purpose: 'taskledger.event-receipt',
    v: 1,
    eventId: Number(eventId),
    taskId: taskId.toLowerCase(),
    action,
    actorId: actorId.toLowerCase(),
    dataHash: dataHash.toLowerCase(),
    entryHash: entryHash.toLowerCase(),
    createdAt: new Date(createdAt).toISOString(),
    keyId: keyId.toLowerCase(),
  });
}

/**
 * Câu được ký của một mốc neo: "lúc issuedAt, chuỗi có eventCount dòng, dòng cuối là lastEventId với
 * hash lastEntryHash". purpose khác biên nhận nên không thể lấy chữ ký của tờ này dán sang tờ kia.
 * @returns {string}
 */
export function buildChainAnchorStatement({ lastEventId, lastEntryHash, eventCount, issuedAt, keyId }) {
  return canonicalJson({
    purpose: 'taskledger.chain-anchor',
    v: 1,
    lastEventId: Number(lastEventId),
    lastEntryHash: lastEntryHash.toLowerCase(),
    eventCount: Number(eventCount),
    issuedAt: new Date(issuedAt).toISOString(),
    keyId: keyId.toLowerCase(),
  });
}
