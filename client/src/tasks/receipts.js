// Biên nhận và khóa server phía trình duyệt (A GĐ7).
//
// Mỗi hành động thành công, server trả kèm một biên nhận có chữ ký server ("đã ghi dòng số N, hash
// H"). Trình duyệt CẤT biên nhận lại, ngoài tầm với của database server. Sau này tab "Kiểm tra toàn
// vẹn" so biên nhận với nhật ký server đang đưa: dòng N biến mất hay có hash khác H là lịch sử đã bị
// viết lại, dù chuỗi hash trong database vẫn liền mạch.
//
// Cất ở localStorage, theo từng tài khoản:
//   - Biên nhận không có gì bí mật (chỉ id, tên hành động, hash) nên không cần mã hóa.
//   - localStorage mất khi người dùng xóa dữ liệu trình duyệt: vì vậy có nút "Tải biên nhận" để
//     người dùng giữ một bản ở nơi khác.
//   - Script XSS có thể xóa hay sửa biên nhận đã cất, nhưng không bịa được biên nhận mới vì không có
//     khóa server; sửa thì chữ ký không còn khớp.
//
// Khóa server: "tin ở lần đầu" (như SSH). Lần đầu thấy thì ghi nhớ mã khóa (keyId). Các lần sau server
// đưa khóa khác thì báo động thay vì lặng lẽ tin khóa mới: kẻ chiếm server có thể thay khóa để ký
// biên nhận giả cho lịch sử đã sửa.
import { serverKeyIdFor } from '@taskledger/shared';
import { api } from '../api/client.js';

/** Giữ tối đa bấy nhiêu biên nhận mỗi tài khoản, bỏ cái cũ nhất khi đầy (localStorage có giới hạn). */
const MAX_RECEIPTS_PER_USER = 2000;
const receiptsStorageKey = userId => `taskledger.receipts.${userId}`;
const PINNED_SERVER_KEY_STORAGE_KEY = 'taskledger.serverKey';

function readJson(storageKey, fallbackValue) {
  try {
    return JSON.parse(localStorage.getItem(storageKey)) ?? fallbackValue;
  } catch {
    return fallbackValue; // dữ liệu hỏng thì coi như chưa có, không làm hỏng cả trang
  }
}

/** Mọi biên nhận đã cất của một tài khoản. */
export function listReceipts(userId) {
  const storedReceipts = readJson(receiptsStorageKey(userId), []);
  return Array.isArray(storedReceipts) ? storedReceipts : [];
}

/** Biên nhận của một nhiệm vụ. */
export const listReceiptsForTask = (userId, taskId) =>
  listReceipts(userId).filter(receipt => receipt.taskId === taskId);

/** Cất một biên nhận (bỏ qua nếu đã có biên nhận cùng dòng nhật ký). */
export function saveReceipt(userId, receipt) {
  if (!receipt?.eventId || !receipt.signature) return;
  const storedReceipts = listReceipts(userId).filter(
    storedReceipt => storedReceipt.eventId !== receipt.eventId,
  );
  storedReceipts.push(receipt);
  try {
    localStorage.setItem(
      receiptsStorageKey(userId),
      JSON.stringify(storedReceipts.slice(-MAX_RECEIPTS_PER_USER)),
    );
  } catch {
    // Hết chỗ hoặc trình duyệt chặn lưu: hành động vẫn đã thành công, chỉ mất biên nhận này.
  }
}

/**
 * Lấy khóa công khai server và so với khóa đã ghi nhớ.
 * @returns {Promise<{ publicKey: object, keyId: string, pinStatus: 'new' | 'same' | 'changed',
 *                     pinnedKey: { publicKey: object, keyId: string } | null }>}
 *   pinStatus 'changed': server đưa khóa khác khóa đã ghi nhớ. Khóa đã ghi nhớ KHÔNG bị thay, để biên
 *   nhận cũ vẫn kiểm bằng khóa cũ.
 */
export async function loadServerKey() {
  const { data } = await api.get('/server-key');
  // Tự tính lại mã khóa: không tin keyId server gửi kèm.
  const keyId = await serverKeyIdFor(data.publicKey);
  const pinnedKey = readJson(PINNED_SERVER_KEY_STORAGE_KEY, null);
  if (!pinnedKey?.keyId) {
    localStorage.setItem(PINNED_SERVER_KEY_STORAGE_KEY, JSON.stringify({ publicKey: data.publicKey, keyId }));
    return {
      publicKey: data.publicKey,
      keyId,
      pinStatus: 'new',
      pinnedKey: { publicKey: data.publicKey, keyId },
    };
  }
  return {
    publicKey: data.publicKey,
    keyId,
    pinStatus: pinnedKey.keyId === keyId ? 'same' : 'changed',
    pinnedKey,
  };
}
