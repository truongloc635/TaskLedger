// Pipeline xử lý MỌI frame client gửi lên (gói M08-R03).
//
// Ý tưởng: thay vì một hàm xử lý dài với hàng chục câu if, frame đi qua lần lượt một MẢNG CÁC BƯỚC
// (lớp). Mỗi lớp có cùng chữ ký:
//
//     (ctx, frame) => ok() | reject(code, message, { closeCode })      (có thể là async)
//
//   - ctx   = { connId, userId, role, ip }: danh tính kết nối, gắn lúc bắt tay (server.js).
//   - frame = { rawData, isBinary, json, message }: lớp trước điền dần cho lớp sau đọc:
//             rawData, isBinary có từ đầu; parseJson điền json; validateFrameSchema điền message.
//   - Trượt một lớp là dừng ngay, frame không tới handler.
//
// Vì sao làm vậy: M09 phải gắn 10 lớp phòng thủ (giới hạn tốc độ, chống phát lại...). Có mảng thì
// M09 chỉ cần chèn hàm vào đúng vị trí (splice), KHÔNG phải sửa handler nào của M08. Mỗi lớp nhỏ,
// test riêng được.
import { clientFrameSchema, WS_IDENTITY_FIELDS, WS_MAX_FRAME_BYTES } from '@taskledger/shared';

/** Mã đóng kết nối (mục 9.3). */
export const CLOSE_CODE = Object.freeze({
  POLICY_VIOLATION: 1008,
  MESSAGE_TOO_BIG: 1009,
  SERVER_OVERLOADED: 1013,
  SESSION_EXPIRED: 4001,
});

export const ok = () => ({ ok: true });

/**
 * Từ chối frame. code và message gửi về client trong tin { type: 'error' }; message bằng tiếng Việt
 * và chung chung, không lộ chi tiết nội bộ. closeCode (tùy chọn): đóng luôn kết nối với mã đó.
 */
export const reject = (code, message, { closeCode } = {}) => ({ ok: false, code, message, closeCode });

// ---------- Các lớp M08 đặt sẵn ----------

/** Frame nhị phân bị từ chối: giao thức chỉ dùng JSON dạng text (mục 9.2). */
export function rejectBinaryFrame(_ctx, frame) {
  return frame.isBinary ? reject('BINARY_FRAME', 'Chỉ nhận tin nhắn dạng văn bản JSON.') : ok();
}

/**
 * Frame tối đa 16 KB. Thư viện ws đã chặn từ trước bằng maxPayload (server.js) và tự đóng 1009;
 * lớp này là lớp chặn thứ hai, phòng khi ai đó đổi cấu hình ws.
 */
export function limitFrameSize(_ctx, frame) {
  return frame.rawData.length > WS_MAX_FRAME_BYTES
    ? reject('FRAME_TOO_LARGE', 'Tin nhắn quá lớn.', { closeCode: CLOSE_CODE.MESSAGE_TOO_BIG })
    : ok();
}

/** Đọc JSON trong try/catch: chuỗi hỏng không được làm sập server. Phải là object (không mảng, số...). */
export function parseJson(_ctx, frame) {
  try {
    frame.json = JSON.parse(frame.rawData.toString('utf8'));
  } catch {
    return reject('BAD_JSON', 'Tin nhắn không phải JSON hợp lệ.');
  }
  const isPlainObject = typeof frame.json === 'object' && frame.json !== null && !Array.isArray(frame.json);
  return isPlainObject ? ok() : reject('BAD_JSON', 'Tin nhắn phải là một đối tượng JSON.');
}

/**
 * Kiểm schema zod strict dùng chung (shared/wsSchemas.js). Qua được thì frame.message là dữ liệu
 * ĐÃ kiểm, handler chỉ đọc frame.message, không bao giờ đọc frame.json.
 *
 * Trường danh tính (senderId, role, from, admin) bị BỎ RA trước khi kiểm, thay vì làm frame bị từ chối:
 *   - Tiêu chí nghiệm thu 3 của M08: tin gửi kèm senderId người khác vẫn được lưu, với senderId THẬT.
 *     Danh tính luôn do server đóng dấu từ ctx, nên trường client khai không có tác dụng gì.
 *   - Lớp chống giả mạo của M09 (lớp 7, mục 11.2) được chèn TRƯỚC lớp này: thấy các trường đó là
 *     ghi sự kiện SPOOF_FIELD và bỏ frame. Khi đó lớp này không bao giờ còn thấy chúng.
 */
export function validateFrameSchema(_ctx, frame) {
  const frameWithoutIdentity = { ...frame.json };
  for (const identityField of WS_IDENTITY_FIELDS) delete frameWithoutIdentity[identityField];

  const result = clientFrameSchema.safeParse(frameWithoutIdentity);
  if (!result.success) return reject('INVALID_FRAME', 'Tin nhắn sai định dạng.');
  frame.message = result.data;
  return ok();
}

/**
 * Các lớp theo thứ tự. M09 chèn lớp của mình vào mảng này, ví dụ chèn lớp chống giả mạo ngay
 * trước bước kiểm schema:
 *   messagePipeline.splice(messagePipeline.indexOf(validateFrameSchema), 0, rejectSpoofFields);
 */
export const messagePipeline = [rejectBinaryFrame, limitFrameSize, parseJson, validateFrameSchema];

/** Cho frame đi qua lần lượt từng lớp; trả kết quả của lớp đầu tiên từ chối, hoặc ok(). */
export async function runPipeline(ctx, frame, layers = messagePipeline) {
  for (const layer of layers) {
    const result = await layer(ctx, frame);
    if (!result.ok) return result;
  }
  return ok();
}
