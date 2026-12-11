# client

Gói M07: giao diện web React (Vite 5, React 18, react-router-dom 6, ethers 6). Chạy cùng cả hệ thống bằng `npm run dev` ở thư mục gốc, mở `https://localhost:5173`.

- Thư viện mã hóa đầu-cuối (M06): `src/crypto/`, xem `src/crypto/README.md`.
- Trang kiểm tra cài đặt (M01): `/kiem-tra`.

## Màn hình

| Màn hình | Đường dẫn             | File                                       | Ai dùng             |
| -------- | --------------------- | ------------------------------------------ | ------------------- |
| SC01–02  | `/dang-nhap`          | `pages/LoginPage.jsx`                      | Mọi người           |
| SC03     | `/thiet-lap`          | `pages/SetupPage.jsx`                      | Tài khoản mới       |
| SC04     | `/mo-khoa`            | `pages/UnlockPage.jsx`                     | Lãnh đạo, Nhân viên |
| SC05     | `/ho-so`              | `pages/ProfilePage.jsx`                    | Mọi người           |
| SC06     | `/nhiem-vu`           | `pages/TaskListPage.jsx`                   | Lãnh đạo, Nhân viên |
| SC07     | `/nhiem-vu/moi`       | `pages/AssignTaskPage.jsx`                 | Lãnh đạo            |
| SC08–11  | `/nhiem-vu/:taskId`   | `pages/TaskDetailPage.jsx`, `TaskChat.jsx` | Lãnh đạo, Nhân viên |
| SC12     | `/kho-luu-tru`        | `pages/ArchivePage.jsx`                    | Lãnh đạo            |
| SC13     | `/quan-tri/tai-khoan` | `pages/AdminUsersPage.jsx`                 | Quản trị viên       |
| SC14     | `/quan-tri/nhat-ky`   | `pages/AdminLogsPage.jsx`                  | Quản trị viên       |
| SC15–16  | `/quan-tri/an-ninh`   | `pages/SecurityPage.jsx`                   | Quản trị viên       |

Chốt chặn điều hướng (`session.jsx`, `requiredGatePath`): chưa đăng nhập thì về SC01, chưa thiết lập xong thì về SC03, chưa mở khóa thì về SC04. Đây chỉ để điều hướng cho tiện: quyền thật do server kiểm ở mọi API.

## Thư mục

| Thư mục / file                               | Việc                                                                                                     |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `api/client.js`                              | axios: header CSRF, 401 thì refresh đúng một lần rồi gọi lại, 403 `SETUP_REQUIRED` về SC03 (R02)         |
| `chain/wallet.js`                            | MetaMask: kiểm mạng 31337, kiểm đúng ví đã liên kết, dịch lỗi contract và lỗi 4001 (R05)                 |
| `chain/chainAction.js`, `useChainAction.jsx` | Luồng 4 bước ghi chain: chuẩn bị, ký, chờ block, `confirm-tx` (R06)                                      |
| `chain/integrity.js`                         | Kiểm toàn vẹn: đọc thẳng node Hardhat bằng `JsonRpcProvider`, tự tính hash (R10)                         |
| `ws/client.js`                               | WebSocket: vé mới mỗi lần nối, nối lại 1/2/4/8 s tối đa 30 s, dừng khi 4001, hàng đợi, kiểm schema (R08) |
| `tasks/`                                     | Mã hóa form giao, upload file, bọc khóa, kiểm formHash; mã hóa chat; kiểm form (R04, R07, R09)           |
| `components/`                                | Component dùng chung (R01); `VulnerableMessage.jsx` là nơi duy nhất được chèn HTML thô                   |

## Những chỗ đáng chú ý

- **Trình duyệt tự tính lại `formHash` trước khi ký `createTask`**, và kiểm ví thành viên, ví người nộp server trả có đúng người đã chọn. Server bị chiếm cũng không lừa được Lãnh đạo ký một form khác.
- **Bài nộp mã hóa ECIES tới khóa công khai của Lãnh đạo.** Khóa của từng file đính kèm nằm trong bản mã đó, không nằm trong `encMeta` (vốn mã bằng khóa nhiệm vụ mà mọi thành viên đều có). Hộp nộp hiện dấu vân tay khóa của Lãnh đạo để đối chiếu trực tiếp.
- **Lý do yêu cầu làm lại** chỉ có hash trên server, nên giao diện tự đăng lý do vào chat (mã hóa đầu-cuối) để Người nộp đọc được.
- **Màn SC15, SC16 dùng API của M09.** Chưa có M09 thì các API đó trả 404 và màn hình báo "cần gói M09".

## Khác với tài liệu

- `GET /tasks/:id` trả thêm `chainTaskId` (để gọi `accept`) và `leaderPublicKey` (để Người nộp mã hóa bài nộp). Tài liệu không có API nào đưa khóa công khai của Lãnh đạo cho Nhân viên.
- Hủy nhiệm vụ không có ô "lý do hủy": API `cancel` chỉ nhận `chatDigest`, lý do nhập vào cũng không được lưu ở đâu.
- Form giao chỉ liệt kê Nhân viên ĐỦ điều kiện (server lọc sẵn ở `/users/staff`), không liệt kê người không chọn được kèm lý do như bản mẫu.

## Test

`npm test -w client` (vitest). Test component chạy trong jsdom (`// @vitest-environment jsdom` ở đầu file).

| Nghiệm thu                                                    | Cách kiểm                                                             |
| ------------------------------------------------------------- | --------------------------------------------------------------------- |
| 1. Các luồng chạy được với backend và MetaMask                | Chạy tay: `npm run dev`, MetaMask nhập ví mẫu của Hardhat, mạng 31337 |
| 2. `dangerouslySetInnerHTML` chỉ có trong `VulnerableMessage` | `test/chat/chat.test.js` grep toàn bộ `src/`                          |
| 3. Không có khóa trong bộ nhớ lưu bền                         | `test/app/acceptance.test.js`                                         |
| 4. Lighthouse Accessibility từ 85                             | Chạy tay trong Chrome DevTools                                        |
| 5. Không lỗi console                                          | Chạy tay                                                              |
| Test component form giao, form nộp                            | `test/components/forms.test.jsx`                                      |
