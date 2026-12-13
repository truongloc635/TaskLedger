// Hook dùng chung cho mọi nút hành động trên nhiệm vụ (giao, nhận, nộp, làm lại, hoàn thành, hủy).
//
// Bản phi tập trung cũ (useChainAction) phải đi 4 bước có hộp thoại: chuẩn bị, ký giao dịch bằng ví,
// chờ đào block, báo server xác nhận. Bản tập trung chỉ còn MỘT lời gọi API: server kiểm quyền, đổi
// trạng thái và ghi nhật ký ngay trong một transaction. Hook này chỉ lo phần "giao diện" chung:
//   - khóa nút trong lúc chờ (isActionRunning), để bấm hai lần không gửi hai yêu cầu;
//   - thành công thì báo một câu (toast); lỗi thì báo đúng câu tiếng Việt server trả về;
//   - thành công thì CẤT biên nhận server trả kèm (A GĐ7), để tab "Kiểm tra toàn vẹn" so về sau.
//
// Cách dùng:
//   const { runTaskAction, isActionRunning } = useTaskAction();
//   const result = await runTaskAction({ successMessage: 'Đã nhận nhiệm vụ.', perform: () => api.post(...) });
//   if (result) loadTask(); // null nghĩa là đã lỗi và đã báo lỗi rồi
import { useCallback, useState } from 'react';
import { apiErrorMessage } from '../api/client.js';
import { useToast } from '../components/Toast.jsx';
import { useSession } from '../session.jsx';
import { saveReceipt } from './receipts.js';

/** Lỗi do chính giao diện ném ra (chưa gọi server), ví dụ thiếu khóa công khai của Lãnh đạo. */
export class TaskActionError extends Error {}

export function useTaskAction() {
  const showToast = useToast();
  const myUserId = useSession()?.user?.id; // null khi dùng ngoài SessionProvider (test form)
  const [isActionRunning, setIsActionRunning] = useState(false);

  const runTaskAction = useCallback(
    async ({ successMessage, perform }) => {
      setIsActionRunning(true);
      try {
        const result = await perform();
        // Mọi API hành động trả { ..., receipt }; perform trả nguyên phản hồi axios nên lấy ở data.
        if (myUserId && result?.data?.receipt) saveReceipt(myUserId, result.data.receipt);
        if (successMessage) showToast(successMessage);
        return result ?? true; // perform không trả gì thì vẫn coi là thành công
      } catch (error) {
        // Lỗi từ server (409 sai trạng thái, 403 sai vai...) có câu tiếng Việt sẵn trong body.
        showToast(error instanceof TaskActionError ? error.message : apiErrorMessage(error), 'bad');
        return null;
      } finally {
        setIsActionRunning(false);
      }
    },
    [showToast, myUserId],
  );

  return { runTaskAction, isActionRunning };
}
