# server/src/task/present/ws

Gói M08: WebSocket chat server.

- Đặc tả: `docs/03 Goi viec/M08 ...docx`, mục 7, 8, 9 của tài liệu thiết kế.
- **Server chỉ chuyển tiếp và lưu bản mã.** Trình duyệt mã hóa đầu-cuối bằng khóa nhiệm vụ (M06). Danh tính người gửi do server đóng dấu từ vé và được ràng buộc vào bản mã qua AAD `{taskId}:{senderId}:{ts}:{nonce}`.

## Luồng một kết nối

1. **Trình duyệt xin vé:** gọi `GET /api/v1/ws-ticket` (có cookie đăng nhập), nhận `{ ticket, expiresInSeconds: 30 }`.
2. **Trình duyệt mở `wss://<host>/ws?ticket=<vé>`.** Server kiểm theo thứ tự, sai bước nào thì từ chối ngay ở bước bắt tay:

   | Kiểm tra                                                           | Sai thì |
   | ------------------------------------------------------------------ | ------- |
   | Đường dẫn là `/ws`                                                 | 404     |
   | Origin thuộc `ALLOWED_ORIGINS`                                     | 403     |
   | Vé đúng, chưa dùng, còn hạn, cùng IP lúc xin, tài khoản còn ACTIVE | 401     |
   | Database lỗi                                                       | 503     |

   Qua hết thì kết nối mang `ctx = { connId, userId, role, ip, displayName }`.

3. **Mỗi frame đi qua `messagePipeline`** (pipeline.js), rồi tới handler theo `type` (handlers/).
4. **Gửi tin:** `room.join` trước, sau đó mới `chat.send` và `chat.history` được.
5. **Nhịp tim:** server ping mỗi 30 giây. 10 giây không có pong thì cắt kết nối.

## Pipeline cho M09

Mỗi lớp có cùng chữ ký `(ctx, frame) => ok() | reject(code, message, { closeCode })`, có thể là async.

- `frame = { rawData, isBinary, json, message }`. Lớp trước điền dần cho lớp sau đọc: `parseJson` điền `json`, `validateFrameSchema` điền `message`.
- Trượt một lớp là dừng, frame không tới handler.
- Handler chỉ đọc `frame.message`, tức dữ liệu đã kiểm.

Lớp M08 đặt sẵn: `rejectBinaryFrame`, `limitFrameSize`, `parseJson`, `validateFrameSchema`. M09 chèn lớp của mình bằng `splice`, không sửa handler:

```js
import { messagePipeline, validateFrameSchema, ok, reject } from '../ws/pipeline.js';
messagePipeline.splice(messagePipeline.indexOf(validateFrameSchema), 0, rejectSpoofFields);
```

## Hàm cho gói khác (M08-R08)

Phần nhiệm vụ gọi các hàm này qua port `Realtime` (`task/wiring.js`); phần identity gọi `disconnectUser` qua `identityHooks` của `task/index.js`.

| Hàm                                      | File                         | Người dùng | Việc                                                      |
| ---------------------------------------- | ---------------------------- | ---------- | --------------------------------------------------------- |
| `broadcastToTask(taskId, message)`       | rooms.js (`broadcastToRoom`) | M05        | Gửi tới mọi kết nối trong phòng                           |
| `notifyUser(userId, message)`            | connections.js               | M05        | Gửi tới mọi tab của một người                             |
| `disconnectUser(userId)`                 | connections.js               | M02        | Đóng mọi tab với mã 4001 (vô hiệu hóa, đổi vai trò)       |
| `broadcastToAdmins(message)`             | connections.js               | M09        | Chỉ gửi kết nối của Quản trị viên                         |
| `lockRoom(taskId)`, `unlockRoom(taskId)` | rooms.js                     |            | Khóa phòng; tự mở sau 2 phút                              |
| `computeChatDigest(taskId)`              | chatClosing.js               | M05        | Khóa phòng rồi tính `{ chatDigest, chatCount }`           |
| `purgeChat(connection, taskId)`          | chatClosing.js               | M05        | Xóa chat trong transaction; phát `chat.purged` sau COMMIT |

**Công thức `chatDigest`** nằm ở `shared/src/taskHashes.js`, để trình duyệt tính lại được:

```
SHA-256(h1 || h2 || ... || hn), với hi = SHA-256(ct + iv)
```

- `||` là nối 32 byte thô của từng hash, không nối chuỗi hex.
- Các tin xếp theo `created_at` rồi `id`.
- Không có tin nào thì kết quả là 32 byte 0.

## Lỗi trả cho client

Mọi lỗi có dạng `{ type: 'error', code, message }`, `message` bằng tiếng Việt và không lộ chi tiết nội bộ.

| Mã                  | Khi nào                                                                                    |
| ------------------- | ------------------------------------------------------------------------------------------ |
| `BINARY_FRAME`      | Frame nhị phân                                                                             |
| `FRAME_TOO_LARGE`   | Frame quá 16 KB; kết nối bị đóng mã 1009                                                   |
| `BAD_JSON`          | Không phải JSON, hoặc JSON không phải object                                               |
| `INVALID_FRAME`     | Sai schema                                                                                 |
| `UNSUPPORTED`       | `chat.typing`, `security.report`: chưa xử lý, chờ M09                                      |
| `ROOM_NOT_FOUND`    | Nhiệm vụ không tồn tại hoặc không có quyền; hai trường hợp trả giống hệt nhau (chống IDOR) |
| `TASK_CLOSED`       | Nhiệm vụ đã kết thúc                                                                       |
| `NOT_IN_ROOM`       | Gửi tin hoặc xem lịch sử khi chưa vào phòng                                                |
| `ROOM_LOCKED`       | Phòng đang khóa để đóng nhiệm vụ                                                           |
| `DUPLICATE_MESSAGE` | Gửi lại tin cùng `id`                                                                      |
| `INVALID_CURSOR`    | `before` không phải tin của phòng này                                                      |
| `INTERNAL`          | Lỗi bất ngờ (database...)                                                                  |

**Mã đóng kết nối:**

- 1009: frame quá lớn.
- 4001: phiên kết thúc (bị vô hiệu hóa, đổi vai trò). Giao diện về trang đăng nhập, không tự nối lại.
- 1006: kết nối bị cắt vì không trả lời ping.

## File

| File                                                                         | Việc                                                                               |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `server.js`                                                                  | Bắt tay, gắn `ctx`, nhận frame, chạy pipeline, gọi handler                         |
| `../../application/wsTicketService.js`, `../http/wsTicketRoutes.js`          | Vé: 32 byte, chỉ lưu SHA-256, 30 giây, dùng một lần, gắn IP                        |
| `pipeline.js`                                                                | Các lớp xử lý frame, mã đóng kết nối                                               |
| `../../infra/realtime/connections.js`                                        | Danh sách kết nối, `sendJson`, `notifyUser`, `disconnectUser`, `broadcastToAdmins` |
| `../../infra/realtime/rooms.js`                                              | Phòng theo nhiệm vụ, khóa phòng, đóng phòng                                        |
| `heartbeat.js`                                                               | Ping 30 giây, chờ pong 10 giây                                                     |
| `../../infra/realtime/chatClosing.js`                                        | `computeChatDigest`, `purgeChat`                                                   |
| `handlers/`                                                                  | `room.join`, `room.leave`, `chat.send`, `chat.history`                             |
| `../../infra/mysql/messageRepository.js`, `../../application/chatService.js` | Lưu tin, trang lịch sử (con trỏ), tin để tính dấu vân tay, xóa chat                |
| `shared/src/wsSchemas.js`                                                    | Schema zod mọi loại tin, dùng chung với M07, M10                                   |

**Vé hết hạn** được event `ev_purge_ws_tickets` của MySQL dọn mỗi 10 phút (`03_events.sql`), server không cần job riêng.

## Khác với tài liệu

- **Trường `senderId`, `role`, `from`, `admin` client tự gửi bị bỏ đi, frame vẫn được xử lý.**
  - Tiêu chí nghiệm thu 3 của M08 yêu cầu tin vẫn được lưu với người gửi thật. Mục 9.2 của tài liệu thiết kế thì yêu cầu bỏ frame và ghi `SPOOF_FIELD`.
  - Cách dung hòa: lớp chống giả mạo của M09 chèn trước `validateFrameSchema` sẽ chặn hẳn frame.
- **Mọi frame client (kể cả `room.join`) phải có đủ `v`, `id`, `ts`, `nonce`, `taskId`** (mục 9.2). Schema chỉ kiểm định dạng. Kiểm `ts` lệch 30 giây và `nonce` dùng lại là lớp chống phát lại của M09.
- **`security.report` có thêm trường `messageId`.** M09-R10 cần biết người gửi tin bị báo.
- **Ngoài `{ connId, userId, role, ip }`, `ctx` có thêm `displayName`** để điền `senderName` của `chat.message`.
- **Thông báo `notify` theo đúng danh sách kind ở mục 9.3.** Nhận việc (Accept) không có kind riêng: Lãnh đạo chỉ thấy qua `task.updated`, tức là khi đang mở phòng của nhiệm vụ đó.
- **Đổi vai trò cũng đóng kết nối chat**, không chỉ khi vô hiệu hóa tài khoản (`routes/admin.js`).

## Giới hạn đã biết

- **Phòng và khóa phòng nằm trong bộ nhớ của một server.** Chạy nhiều server thì cần thêm kênh chung giữa các server, ví dụ Redis pub/sub.
- **Tin gửi sát lúc khóa phòng có thể lọt vào sau lúc tính dấu vân tay.** Khi đó M05 trả `CHAT_DIGEST_MISMATCH`, Lãnh đạo lấy lại dấu vân tay và ký lại. Dữ liệu không bao giờ sai.
- **Đang ở trong phòng mà mất quyền thì vẫn ở trong phòng**, vì quyền chỉ được kiểm lúc bắt tay và lúc vào phòng. Ba lớp chặn trường hợp này:
  - vô hiệu hóa tài khoản hay đổi vai trò thì kết nối bị đóng;
  - hạ cấp mật bị M05 chặn khi người đó còn nhiệm vụ mở có cấp mật cao hơn;
  - lớp 9 của M09 kiểm lại quyền ở mỗi tin.

## Tiêu chí nghiệm thu (test trong `server/test/ws.test.js` trừ khi ghi khác)

| #   | Tiêu chí                                                                 | Test                                                  |
| --- | ------------------------------------------------------------------------ | ----------------------------------------------------- |
| 1   | Hai client cùng phòng nhận tin dưới 300 ms                               | "Nghiệm thu 1 và 3"                                   |
| 2   | Không phải thành viên, vé dùng lần hai, vé từ IP khác đều bị từ chối     | Ba test "Nghiệm thu 2"                                |
| 3   | `senderId` giả: tin lưu với người gửi thật                               | "Nghiệm thu 1 và 3"; `wsPipeline.test.js`             |
| 4   | `computeChatDigest` khớp cách tính độc lập                               | "Nghiệm thu 4 và 5"; `shared/test/taskHashes.test.js` |
| 5   | Sau `purgeChat`, không còn tin của nhiệm vụ và client nhận `chat.purged` | "Nghiệm thu 4 và 5"; test rollback                    |
