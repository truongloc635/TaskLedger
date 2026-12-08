// Cân bằng thời gian phản hồi của đăng nhập thất bại (chống dò username qua thời gian, mục 10.2).
//
// Hash giả (password.js) làm cân phần argon2, nhưng nhánh username CÓ THẬT còn phải ghi bộ đếm sai
// vào DB (lockout.recordFailure), còn nhánh KHÔNG TỒN TẠI thì không. Khi DB bận, phần ghi này chậm
// hẳn đi và lộ username có thật. Vì vậy mọi lần thất bại đều được kéo dài tới cùng một thời gian
// tối thiểu, nên thời gian phản hồi không còn phụ thuộc vào nhánh đã chạy.
import { setTimeout as sleep } from 'node:timers/promises';

// Phải lớn hơn thời gian thật của nhánh chậm nhất (argon2 + transaction), kể cả khi máy bận.
export const LOGIN_FAIL_MIN_MS = 300;

/** Chờ cho tới khi đủ minMs kể từ startedAt (lấy từ performance.now()). */
export async function padTo(startedAt, minMs = LOGIN_FAIL_MIN_MS) {
  const remaining = minMs - (performance.now() - startedAt);
  if (remaining > 0) await sleep(remaining);
}
