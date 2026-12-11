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

| Thư mục / file                               | Việc                                                                                                                                     |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `api/client.js`                              | axios: header CSRF, 401 thì refresh đúng một lần rồi gọi lại, 403 `SETUP_REQUIRED` về SC03 (R02)                                         |
| `chain/wallet.js`                            | Ví trong trình duyệt: signer mở bằng mật khẩu khóa, nối thẳng node 31337, kiểm đúng ví đã liên kết, liên kết ví, dịch lỗi contract (R05) |
| `chain/chainAction.js`, `useChainAction.jsx` | Luồng 4 bước ghi chain: chuẩn bị, **người dùng bấm Ký**, chờ block, `confirm-tx` (R06)                                                   |
| `chain/integrity.js`                         | Kiểm toàn vẹn: đọc thẳng node Hardhat bằng `JsonRpcProvider`, tự tính hash (R10)                                                         |
| `ws/client.js`                               | WebSocket: vé mới mỗi lần nối, nối lại 1/2/4/8 s tối đa 30 s, dừng khi 4001, hàng đợi, kiểm schema (R08)                                 |
| `tasks/`                                     | Mã hóa form giao, upload file, bọc khóa, kiểm formHash; mã hóa chat; kiểm form (R04, R07, R09)                                           |
| `components/`                                | Component dùng chung (R01); `VulnerableMessage.jsx` là nơi duy nhất được chèn HTML thô                                                   |

## Những chỗ đáng chú ý

- **Trình duyệt tự tính lại `formHash` trước khi ký `createTask`**, và kiểm ví thành viên, ví người nộp server trả có đúng người đã chọn. Server bị chiếm cũng không lừa được Lãnh đạo ký một form khác.
- **Bài nộp mã hóa ECIES tới khóa công khai của Lãnh đạo.** Khóa của từng file đính kèm nằm trong bản mã đó, không nằm trong `encMeta` (vốn mã bằng khóa nhiệm vụ mà mọi thành viên đều có). Hộp nộp hiện dấu vân tay khóa của Lãnh đạo để đối chiếu trực tiếp.
- **Lý do yêu cầu làm lại** chỉ có hash trên server, nên giao diện tự đăng lý do vào chat (mã hóa đầu-cuối) để Người nộp đọc được.
- **Màn SC15, SC16 dùng API của M09.** Chưa có M09 thì các API đó trả 404 và màn hình báo "cần gói M09".

## Khác với tài liệu

- `GET /tasks/:id` trả thêm `chainTaskId` (để gọi `accept`) và `leaderPublicKey` (để Người nộp mã hóa bài nộp). Tài liệu không có API nào đưa khóa công khai của Lãnh đạo cho Nhân viên.
- Hủy nhiệm vụ không có ô "lý do hủy": API `cancel` chỉ nhận `chatDigest`, lý do nhập vào cũng không được lưu ở đâu.
- **Không dùng MetaMask (GĐ11–GĐ14), xem mục dưới.**
- Form giao chỉ liệt kê Nhân viên ĐỦ điều kiện (server lọc sẵn ở `/users/staff`), không liệt kê người không chọn được kèm lý do như bản mẫu.

## Ví trong trình duyệt thay MetaMask (GĐ11–GĐ14)

Tài liệu thiết kế (mục 8, US-04) ghi người dùng ký giao dịch bằng **ví MetaMask**. Bản này bỏ MetaMask để
người dùng không phải cài tiện ích, nhập khóa ví hay chuyển mạng, nhưng **giữ nguyên nguyên tắc "mỗi
người tự ký bằng ví riêng"**:

1. **Sinh ví (SC03).** Trình duyệt sinh khóa ví secp256k1 cùng lúc với khóa ECDH. Hai khóa được bọc chung
   một bản mã AES-GCM, khóa lấy từ mật khẩu khóa (PBKDF2 310000 vòng). Bản rõ có dạng
   `"TLW1" ‖ khóa ví 32 byte ‖ PKCS8`. Server chỉ giữ bản mã nên không ký thay được.
2. **Liên kết ví.** Trình duyệt ký thông điệp chứa nonce bằng ví mới rồi gửi `POST /wallet/link` (API của
   M04, không đổi). Server ghi ví lên contract (`setMember`) và trên chain local thì nạp 1 ETH thử làm gas.
3. **Ký giao dịch.** Hộp thoại 4 bước dừng ở bước 2, hiện hàm và tham số, chờ người dùng bấm **Ký** hoặc
   **Từ chối**. `runChainAction` bắt buộc có `approveSignature`, không có thì báo lỗi, nên không có đường
   ký ngầm. Bấm Ký thì trình duyệt ký bằng ví trong bộ nhớ và gửi thẳng tới `http://127.0.0.1:8545`.
4. **Chain local khởi động lại** (mỗi lần `npm run dev`). Lúc server khởi động, `reconcile` đăng ký lại ví
   và nạp lại gas.

So với MetaMask:

|                        | MetaMask (tài liệu)                 | Ví trong trình duyệt (bản này)                                              |
| ---------------------- | ----------------------------------- | --------------------------------------------------------------------------- |
| Cài đặt                | Cài tiện ích, thêm mạng, nhập khóa  | Không cần gì                                                                |
| Chống chối bỏ          | Có                                  | Có: khóa ví chỉ mở được bằng mật khẩu khóa của chính người đó               |
| Khóa nằm ở đâu         | Trong tiện ích, tách khỏi trang web | Trong bộ nhớ của tab (dạng byte, vì Web Crypto không hỗ trợ secp256k1)      |
| Script XSS lọt vào tab | Không đọc được khóa ví              | Đọc được khóa ví khi tab đang mở                                            |
| Phí gas trên mạng thật | Người dùng tự nạp                   | Cần dịch vụ trả gas hộ (paymaster, relayer); ở local thì server nạp ETH thử |

Điểm yếu XSS được giảm bằng ba lớp:

- CSP chặn script lạ.
- React luôn hiển thị văn bản thuần. `VulnerableMessage` chỉ chèn HTML khi đang ở chế độ VULNERABLE và bật DEMO_MODE.
- Khóa ví chỉ sống tới khi đóng tab, tải lại trang hoặc đăng xuất. Lúc đăng xuất, `keyStore.clear()` ghi số 0 lên khóa trước khi bỏ.

Tài khoản tạo khóa trước GĐ11 vẫn mở khóa được, nhưng không có ví. SC04 báo rõ và gợi ý nhờ Quản trị viên
đặt lại khóa.

## Test

`npm test -w client` (vitest). Test component chạy trong jsdom (`// @vitest-environment jsdom` ở đầu file).

| Nghiệm thu                                                    | Cách kiểm                                                                                     |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| 1. Các luồng chạy được với backend và blockchain              | Chạy tay: `npm run dev`, đăng nhập, thiết lập, giao và nhận nhiệm vụ (không cần cài tiện ích) |
| 2. `dangerouslySetInnerHTML` chỉ có trong `VulnerableMessage` | `test/chat/chat.test.js` grep toàn bộ `src/`                                                  |
| 3. Không có khóa trong bộ nhớ lưu bền                         | `test/app/acceptance.test.js`                                                                 |
| 4. Lighthouse Accessibility từ 85                             | Chạy tay trong Chrome DevTools                                                                |
| 5. Không lỗi console                                          | Chạy tay                                                                                      |
| Test component form giao, form nộp                            | `test/components/forms.test.jsx`                                                              |
| Ký trong app: Ký/Từ chối, không ký ngầm, sai ví               | `test/chain/chainAction.test.js`, `test/components/confirmTx.test.jsx`                        |
| Khóa ví bọc bằng passphrase                                   | `test/crypto/keys.test.js`                                                                    |
