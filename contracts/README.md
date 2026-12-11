# contracts: smart contract TaskLedger (gói M03)

`contracts/TaskLedger.sol` giữ vòng đời nhiệm vụ T1 đến T7 trên blockchain:

- **Chỉ lưu hash và địa chỉ ví**, không bao giờ lưu nội dung.
- **Tự kiểm vai trò, cấp mật và trạng thái.** Kể cả khi server bị chiếm quyền, không ai giả hay xóa được lịch sử (BR-09).

## Lệnh

| Lệnh                            | Việc                                                                             |
| ------------------------------- | -------------------------------------------------------------------------------- |
| `npm test -w contracts`         | Chạy test trên chain trong bộ nhớ, không cần node chạy sẵn                       |
| `npm run coverage -w contracts` | Báo cáo độ phủ (solidity-coverage), ghi vào `contracts/coverage/`                |
| `npm run node -w contracts`     | Bật node Hardhat ở `127.0.0.1:8545`, chain ID 31337                              |
| `npm run deploy -w contracts`   | Deploy, ghi `shared/contract.json` (địa chỉ, ABI, `deployBlock`), đăng ký ví mẫu |
| `npm run seed -w contracts`     | Chỉ đăng ký lại ví mẫu cho contract đã deploy                                    |

`npm run dev` ở thư mục gốc tự bật node, deploy rồi mới chạy server.

`shared/contract.json` không được commit, vì địa chỉ contract đổi mỗi lần bật node mới.

## Giao diện

Giao diện contract đúng như khối Solidity ở mục 8 của tài liệu thiết kế:

- 3 enum: `Role`, `Status`, `Action`;
- struct `Task`;
- 4 mapping public;
- 2 sự kiện: `MemberSet`, `TaskEvent`;
- 8 hàm.

| Hàm              | Ai gọi                | Trạng thái                                       | `dataHash` trong `TaskEvent` |
| ---------------- | --------------------- | ------------------------------------------------ | ---------------------------- |
| `setMember`      | registrar (server)    | không liên quan                                  | không phát `TaskEvent`       |
| `createTask`     | Lãnh đạo              | (mới) → Assigned (T1)                            | `formHash`                   |
| `accept`         | Người nộp             | Assigned → InProgress (T2)                       | `0`                          |
| `reportCannotDo` | thành viên            | Assigned hoặc InProgress, giữ nguyên (T3)        | `reasonHash`                 |
| `submit`         | Người nộp             | InProgress → Submitted (T4)                      | `submissionHash`             |
| `requestRework`  | Lãnh đạo của nhiệm vụ | Submitted → InProgress, `reworkCount + 1` (T5)   | `reasonHash`                 |
| `complete`       | Lãnh đạo của nhiệm vụ | Submitted → Completed (T6)                       | `chatDigest`                 |
| `cancel`         | Lãnh đạo của nhiệm vụ | Assigned, InProgress, Submitted → Cancelled (T7) | `chatDigest`                 |

## Lỗi (cho M07 dịch sang tiếng Việt)

Contract chỉ dùng custom error, không dùng chuỗi revert. Đọc tên lỗi bằng `ledger.interface.parseError(data).name`.

| Lỗi               | Gợi ý thông báo                                                                    |
| ----------------- | ---------------------------------------------------------------------------------- |
| `NotRegistrar`    | Chỉ máy chủ hệ thống được đăng ký ví.                                              |
| `NotLeader`       | Bạn không phải Lãnh đạo của nhiệm vụ này, hoặc ví đã bị thu hồi.                   |
| `NotSubmitter`    | Chỉ Người nộp của nhiệm vụ được làm việc này.                                      |
| `NotMember`       | Bạn không phải thành viên của nhiệm vụ này.                                        |
| `BadStatus`       | Nhiệm vụ đang ở trạng thái không cho phép thao tác này.                            |
| `ClearanceTooLow` | Cấp mật không đủ cho nhiệm vụ này.                                                 |
| `BadMembers`      | Danh sách thành viên không hợp lệ (1 đến 10 Nhân viên, không trùng, có Người nộp). |
| `BadDeadline`     | Hạn chót phải ở tương lai.                                                         |
| `BadClearance`    | Cấp mật phải từ 1 đến 3.                                                           |

## Cho server (M04)

- **Nghe sự kiện `TaskEvent`.** Mỗi chuyển trạng thái phát **đúng một** sự kiện. Dùng `txHash` làm khóa chống áp dụng trùng; M05 `applyChainEvent` đã làm việc này.
- **`at` là thời gian của block** (giây), không phải giờ máy người gọi.
- **Quét từ `deployBlock`** trong `shared/contract.json`, không cần quét từ block 0.
- **`setMember` là hàm duy nhất server gọi**, bằng tài khoản Hardhat số 0 (registrar).
  - Thu hồi một ví thì gọi `setMember(ví, Role.None, 0)`.
  - Phải xử lý xong nhiệm vụ mở trước khi thu hồi ví của Lãnh đạo: Lãnh đạo bị thu hồi không hủy được nhiệm vụ cũ nữa. M02 đã chặn trường hợp này.

## Tiêu chí nghiệm thu

| #   | Tiêu chí                                                                   | Test hoặc cách kiểm                                                                                                           |
| --- | -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| 1   | Mỗi chuyển trạng thái T1 đến T7 có test hợp lệ, đúng sự kiện và `dataHash` | Các khối "đường đi chính", "T3", "T5", "T7"; "Nghiệm thu 1: ... phát đúng MỘT TaskEvent"                                      |
| 2   | Mỗi dòng của bảng điều kiện revert có test đúng custom error               | "createTask kiểm đủ điều kiện", "đăng ký ví", "Nghiệm thu 2: các dòng còn lại", cùng các test sai người gọi và sai trạng thái |
| 3   | Không gọi được hàm nào sau Completed hoặc Cancelled                        | "Nghiệm thu 3": cả 6 hàm đều revert `BadStatus`                                                                               |
| 4   | Độ phủ dòng và nhánh từ 90%                                                | `npm run coverage -w contracts`: **100% dòng, 100% nhánh**                                                                    |
| 5   | `npm run dev` deploy được và ghi `shared/contract.json`                    | Chạy `npm run node` rồi `npm run deploy:dev`: file có địa chỉ, ABI gồm 8 hàm và 9 lỗi; 5 ví mẫu có vai trò khớp database      |

## Khác với tài liệu

- **Kiểm lại vai trò và cấp mật hiện tại ở mọi hành động**, không chỉ lúc tạo nhiệm vụ.
  - Bảng ở mục 8 chỉ yêu cầu kiểm "sender là submitter", "sender là leader".
  - Không kiểm lại thì ví đã bị thu hồi (role None) vẫn nhận, nộp, hủy được nhiệm vụ cũ, trái M03-R06.
  - Kiểm lại cấp mật ở mỗi hành động là lớp thứ hai: M02 đã chặn hạ cấp mật khi người đó còn nhiệm vụ mở.
- **`classification` phải từ 1 đến 3, nếu sai trả `BadClearance`.** Bảng ở mục 8 không ghi điều kiện này. Không chặn thì mức mật 0 lọt qua mọi phép so cấp mật.
- **`setMember` với vai trò khác None mà `clearance = 0` cũng bị `BadClearance`.**
- **Script đăng ký 5 ví mẫu (tài khoản Hardhat 1 đến 5) chỉ chạy khi `SEED_CHAIN=true`.** Từ M07 GĐ12 người dùng mẫu không có ví cố định: ví sinh trong trình duyệt và tự đăng ký lên contract lúc liên kết (server nạp sẵn 1 ETH thử làm gas).
- **Bỏ lỗi `NotImplemented`** của bản khung M01, vì mọi hàm đã làm xong.
