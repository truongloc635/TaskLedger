# client/src/chain

M07: ví trong trình duyệt (GĐ13, thay MetaMask), luồng 4 bước có nút Ký, gọi contract, xác minh hash trực tiếp từ node.

- `wallet.js`: signer là ví mở bằng mật khẩu khóa (`keyStore`), nối thẳng `http://127.0.0.1:8545`; `linkBrowserWallet` ký nonce để liên kết ví.
- `chainAction.js`: chuẩn bị, **chờ người dùng bấm Ký** (`approveSignature` bắt buộc), gửi, chờ block, xác nhận với server.
- `integrity.js`: đọc sự kiện thẳng từ node để kiểm toàn vẹn (R10).
