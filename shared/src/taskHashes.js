// Cách tính hash của nhiệm vụ (mục 8 tài liệu thiết kế), gói M05.
//
// Vì sao đặt ở thư mục shared/ (dùng chung) mà không đặt trong server:
//   formHash được tính ở HAI nơi. Server tính để ghi vào database và nhật ký task_events; trình
//   duyệt tự tính lại để "xác minh toàn vẹn" (US-22) bằng cách so với hash trong nhật ký. Hai nơi
//   phải ra CÙNG MỘT kết quả từng bit một. Dùng chung đúng một hàm là cách chắc chắn nhất; mỗi bên
//   tự viết một bản thì chỉ cần lệch một dấu cách cũng ra hash khác và báo "Đã bị thay đổi" sai.
import { canonicalJson } from './canonicalJson.js';
import { sha256Hex, ZERO_HASH } from './hash.js';

/** Sắp xếp bản sao của mảng, không sửa mảng gốc người gọi truyền vào. */
const sortedCopy = values => [...values].sort();

/**
 * formHash = SHA-256 của JSON chuẩn:
 *   { v: 2, encTitle, encDescription, attachments, classification, deadline, members, submitter }
 *
 * - v: 2             số phiên bản công thức. Bản 1 (phi tập trung) băm địa chỉ ví; bản 2 (tập trung)
 *                    băm id tài khoản vì không còn ví. Đổi công thức thì tăng số này để hai loại hash
 *                    không bao giờ bị nhầm với nhau.
 * - encTitle, encDescription   BẢN MÃ { ct, iv }. Hash tính trên bản mã, không phải nội dung thật,
 *                    nên server tính được mà không cần biết nội dung.
 * - attachments      danh sách sha256 của file đính kèm, ĐÃ SẮP XẾP.
 * - deadline         số GIÂY (không phải mili giây), cùng đơn vị với API.
 * - members, submitter   id tài khoản (UUID) CHỮ THƯỜNG, members ĐÃ SẮP XẾP.
 *
 * Vì sao phải sắp xếp và đổi chữ thường: cùng một nhiệm vụ nhưng trình duyệt gửi thành viên theo
 * thứ tự [B, A] còn database trả [A, B], hay id viết hoa viết thường lẫn lộn, thì JSON khác nhau, ra
 * hash khác nhau. Chuẩn hóa trước khi băm để thứ tự và kiểu chữ không làm đổi kết quả.
 *
 * @returns {Promise<string>} "0x" + 64 ký tự hex (cột CHAR(66) trong MySQL)
 */
export function computeFormHash({
  encTitle,
  encDescription,
  attachmentHashes,
  classification,
  deadlineSeconds,
  memberIds,
  submitterId,
}) {
  const hashInput = {
    v: 2,
    encTitle,
    encDescription,
    attachments: sortedCopy(attachmentHashes.map(hash => hash.toLowerCase())),
    classification,
    deadline: deadlineSeconds,
    members: sortedCopy(memberIds.map(memberId => memberId.toLowerCase())),
    submitter: submitterId.toLowerCase(),
  };
  return sha256Hex(canonicalJson(hashInput));
}

/**
 * reasonHash = SHA-256 của chuỗi ct NỐI VỚI iv (mục 8), dùng cho lý do "không thực hiện được" (T3)
 * và lý do yêu cầu làm lại (T5).
 * Vì sao băm cả iv: cùng một nội dung mã hóa với iv khác nhau cho ra ct khác nhau. Băm cả hai thì
 * hash xác định DUY NHẤT một bản mã; đổi iv hay đổi ct đều làm hash đổi.
 */
export function computeReasonHash({ ct, iv }) {
  return sha256Hex(ct + iv);
}

/**
 * submissionHash = SHA-256 của JSON chuẩn:
 *   { v: 2, taskId, version, encContent, attachments: sha256 đã sắp xếp }
 *
 * Vì sao có taskId và version trong hash: nếu chỉ băm nội dung, người nộp có thể nộp lại Y HỆT
 * bài v1 làm bài v3, hay đem bài của nhiệm vụ này nộp cho nhiệm vụ khác, mà hash vẫn trùng. Gắn mã
 * nhiệm vụ và số phiên bản vào hash thì mỗi lần nộp có một dấu vân tay riêng, không thể dùng lại.
 */
export function computeSubmissionHash({ taskId, version, encContent, attachmentHashes }) {
  const hashInput = {
    v: 2, // bản 1 băm số nhiệm vụ trên blockchain; bản 2 băm id nhiệm vụ (UUID)
    taskId,
    version,
    encContent,
    attachments: sortedCopy(attachmentHashes.map(hash => hash.toLowerCase())),
  };
  return sha256Hex(canonicalJson(hashInput));
}

/**
 * chatDigest: "dấu vân tay" của toàn bộ cuộc chat, ghi vào nhật ký task_events khi nhiệm vụ kết thúc
 * (mục 8, BR-06). Sau đó chat bị xóa vĩnh viễn; ai giữ bản sao chat muốn chứng minh "đây đúng là cuộc
 * chat đó" thì tính lại và so với dấu vân tay trong nhật ký.
 *
 *   chatDigest = SHA-256( h1 || h2 || ... || hn ),  với hi = SHA-256(ct + iv) của tin thứ i
 *
 * - "||" là nối 32 BYTE THÔ của từng hi (không nối chữ hex "0x..."): tài liệu không nói rõ, nên chọn
 *   cách chuẩn của các cấu trúc băm. Server và trình duyệt cùng gọi hàm này nên không thể lệch nhau.
 * - hi băm cả ct và iv, giống reasonHash: đổi một byte bản mã hay iv của bất kỳ tin nào là
 *   chatDigest đổi. Đổi THỨ TỰ tin cũng làm chatDigest đổi.
 * - messages PHẢI xếp theo created_at rồi id (người gọi tự xếp, ví dụ bằng ORDER BY).
 * - Không có tin nào: 32 byte 0 (ZERO_HASH), theo mục 8.
 *
 * @param {{ ct: string, iv: string }[]} messages
 */
export async function computeChatDigest(messages) {
  if (messages.length === 0) return ZERO_HASH;
  const allMessageHashes = new Uint8Array(messages.length * 32);
  for (const [index, { ct, iv }] of messages.entries()) {
    allMessageHashes.set(hexToBytes(await sha256Hex(ct + iv)), index * 32);
  }
  return sha256Hex(allMessageHashes);
}

/** "0x" + 64 ký tự hex thành 32 byte. */
function hexToBytes(prefixedHex) {
  const hex = prefixedHex.slice(2);
  const bytes = new Uint8Array(hex.length / 2);
  for (let index = 0; index < bytes.length; index++) {
    bytes[index] = parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}
