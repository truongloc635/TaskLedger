// Luật của BẢN SAO IPFS phía server (A GĐ1 bản sao): có nên đóng gói lúc này không. Luật thuần,
// không biết MySQL hay IPFS, test được không cần gì chạy (giống ledger/domain/anchorRules.js).
//
// Phần kiểm gói (follower và công cụ khôi phục cũng cần) nằm ở shared/src/replicaBundle.js.
import { ZERO_HASH } from '@taskledger/shared';

/**
 * @param {{ seq: number, cid: string, lastEventId: number, lastEntryHash: string } | null} latestBundle
 *        gói mới nhất đã ghi sổ (null: chưa có gói nào)
 * @param {{ events: Array<{ id: number, prevHash: string }> }} segment  đoạn nhật ký ngay sau gói đó
 * @returns {{ shouldPublish: true } | { shouldPublish: false, reason: string, message: string }}
 */
export function planReplicaBundle(latestBundle, segment) {
  if (segment.events.length === 0) {
    return {
      shouldPublish: false,
      reason: 'NOTHING_NEW',
      message: latestBundle
        ? `Không có dòng nhật ký mới kể từ gói số ${latestBundle.seq} (dòng #${latestBundle.lastEventId}).`
        : 'Nhật ký chưa có dòng nào: chưa có gì để đóng gói.',
    };
  }
  // Dòng đầu của đoạn mới phải móc vào dòng cuối của gói trước. Không móc được nghĩa là nhật ký ĐÃ GỬI ĐI
  // đã bị viết lại trong database (hoặc database đã bị thay). Không đóng gói tiếp: gói mới sẽ rẽ nhánh
  // khỏi bản sao bên khác đang giữ. Báo to để Quản trị viên điều tra.
  const expectedPrevHash = latestBundle ? latestBundle.lastEntryHash : ZERO_HASH;
  if (segment.events[0].prevHash.toLowerCase() !== expectedPrevHash.toLowerCase()) {
    return {
      shouldPublish: false,
      reason: 'REPLICA_FORK',
      message: latestBundle
        ? `Dòng #${segment.events[0].id} không móc vào dòng #${latestBundle.lastEventId} của gói số ${latestBundle.seq}: nhật ký đã gửi sang bản sao đã bị viết lại.`
        : `Dòng nhật ký đầu tiên (#${segment.events[0].id}) không móc vào đầu chuỗi.`,
    };
  }
  return { shouldPublish: true };
}
