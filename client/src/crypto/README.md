# client/src/crypto: thư viện mật mã phía trình duyệt (gói M06)

Mã hóa đầu-cuối bằng Web Crypto API có sẵn trong trình duyệt và Node 20+. Không dùng thư viện ngoài.

- **Chỉ import từ `index.js`.** Giao diện (M07) và script tấn công (M10) import từ đây, không import file con.
- **Dữ liệu nhị phân vào/ra luôn là Base64 chuẩn** (`+`, `/`, có `=`), đúng định dạng server M05 kiểm.
- **Khóa trong bộ nhớ luôn là `CryptoKey`.** Khóa bí mật và khóa nhiệm vụ của người nhận đều **không xuất được**.

| File           | Việc                                                          | Yêu cầu  |
| -------------- | ------------------------------------------------------------- | -------- |
| `encoding.js`  | Byte ↔ Base64, văn bản ↔ UTF-8, byte ngẫu nhiên               | R11      |
| `symmetric.js` | AES-256-GCM cho văn bản, AAD chat, nonce                      | R05, R06 |
| `keys.js`      | Cặp khóa ECDH P-256, bọc bằng mật khẩu khóa, dấu vân tay      | R01–R03  |
| `ecies.js`     | Khóa nhiệm vụ, bọc cho từng người, bài nộp gửi riêng Lãnh đạo | R04, R07 |
| `files.js`     | Mã hóa file bằng khóa file riêng                              | R08      |
| `xss.js`       | Quét mẫu XSS sau khi giải mã                                  | R09      |
| `keyStore.js`  | Kho khóa trong bộ nhớ của tab                                 | R10      |

## API

| Hàm                                                                 | Trả về                                                                                 | Ghi chú                                                                                                                                                                                                              |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `generateUserKeys(passphrase)`                                      | `{ publicKeyJwk, signingPublicKeyJwk, encPrivateKey: { ct, iv, salt, iterations } }`   | Hai khóa công khai gửi `PUT /me/keys`; `encPrivateKey` cất trên thiết bị bằng `src/deviceKeys.js` (A GĐ9), không lên server. Bản mã gồm khóa ECDH và khóa ký ECDSA (A GĐ6). PBKDF2-SHA256, salt 16 byte, 310000 vòng |
| `unlockPrivateKey(encPrivateKey, passphrase)`                       | `CryptoKey` (không xuất được)                                                          | Sai mật khẩu: ném `WrongPassphraseError` (`name = 'WrongPassphrase'`)                                                                                                                                                |
| `unlockUserKeys(encPrivateKey, passphrase)`                         | `{ privateKey, signingKey }`                                                           | Cả hai là `CryptoKey` không xuất được. Bản mã kiểu cũ thì `signingKey = null`                                                                                                                                        |
| `signTaskAction(signingKey, { taskId, action, actorId, dataHash })` | `{ value, signedAt }`                                                                  | Chữ ký ECDSA P-256 (r ‖ s, Base64) trên `buildActionStatement` của shared; gửi làm `body.signature`                                                                                                                  |
| `fingerprint(publicKeyJwk)`                                         | `"1A2B 3C4D ... (8 nhóm)"`                                                             | SHA-256 khóa raw, 16 byte đầu, in hoa                                                                                                                                                                                |
| `newTaskKey()`                                                      | `CryptoKey` AES-256-GCM                                                                | Lãnh đạo sinh khi giao nhiệm vụ                                                                                                                                                                                      |
| `wrapKeyFor(taskKey, recipientPublicJwk, info)`                     | `{ ct, iv, ephPub }`                                                                   | `info = taskKeyInfo(taskId, userId người nhận)`                                                                                                                                                                      |
| `unwrapKey(wrap, myPrivateKey, info)`                               | `CryptoKey` (không xuất được)                                                          | Sai người, sai nhiệm vụ, bị sửa: ném lỗi                                                                                                                                                                             |
| `encryptText(key, text, aad?)`                                      | `{ ct, iv }`                                                                           | IV 12 byte ngẫu nhiên mỗi lần                                                                                                                                                                                        |
| `decryptText(key, encrypted, aad?)`                                 | `string`                                                                               | Bị sửa hoặc sai AAD: ném lỗi                                                                                                                                                                                         |
| `chatAad(taskId, senderId, ts, nonce)`, `newNonce()`                | chuỗi                                                                                  | `senderId` lấy từ server đóng dấu, không lấy từ nội dung tin                                                                                                                                                         |
| `encryptForLeader(leaderPublicJwk, obj, taskId)`                    | `{ ct, iv, ephPub }`                                                                   | Gửi lên làm `encContent`                                                                                                                                                                                             |
| `decryptFromStaff(myPrivateKey, encrypted, taskId)`                 | đối tượng gốc                                                                          |                                                                                                                                                                                                                      |
| `encryptFile(file)`                                                 | `{ blob, fileKeyRaw, sha256 }`                                                         | `sha256` là hash của bản mã, đúng giá trị server tính. Quá 10 MB: `FileTooLargeError`                                                                                                                                |
| `decryptFile(blob, fileKeyRaw, mimeType?)`                          | `Blob`                                                                                 |                                                                                                                                                                                                                      |
| `scanXss(text)`                                                     | `{ isSuspicious, matchedPatterns }`                                                    | Chỉ trả tên mẫu: `SCRIPT_TAG`, `EVENT_HANDLER`, `JAVASCRIPT_URL`                                                                                                                                                     |
| `keyStore`                                                          | `setPrivateKey`, `getPrivateKey`, `setTaskKey`, `getTaskKey`, `forgetTaskKey`, `clear` | Gọi `clear()` khi đăng xuất                                                                                                                                                                                          |

### Ví dụ: Lãnh đạo giao nhiệm vụ

```js
const taskId = crypto.randomUUID();
const taskKey = await newTaskKey();
const body = {
  id: taskId,
  encTitle: await encryptText(taskKey, title),
  encDescription: await encryptText(taskKey, description),
  leaderKeyWrap: await wrapKeyFor(taskKey, myPublicJwk, taskKeyInfo(taskId, myUserId)),
  members: await Promise.all(
    members.map(async m => ({
      userId: m.id,
      keyWrap: await wrapKeyFor(taskKey, m.publicKey, taskKeyInfo(taskId, m.id)),
    })),
  ),
  // classification, deadline, submitterId, attachmentIds như M05
};
```

### File đính kèm

Khóa file (`fileKeyRaw`) được cất cùng tên gốc và kiểu MIME trong `encMeta`:

- **File của form giao:** mã hóa `encMeta` bằng khóa nhiệm vụ: `encryptText(taskKey, JSON.stringify({ name, type, fileKeyRaw }))`.
- **File của bài nộp:** đặt khóa file vào đối tượng gửi `encryptForLeader`.

## Tiêu chí nghiệm thu

| #   | Tiêu chí                                                            | Test                                                                                        |
| --- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| 1   | Mã hóa rồi giải mã ra đúng: văn bản tiếng Việt, file 10 MB          | `symmetric.test.js`, `files.test.js`, `ecies.test.js` ("Nghiệm thu 1")                      |
| 2   | Sửa 1 byte, sai AAD, sai mật khẩu khóa, sai người nhận: đều ném lỗi | "Nghiệm thu 2" trong `symmetric`, `keys`, `ecies`, `files`                                  |
| 3   | Bọc khóa cho 11 người, mỗi người mở đúng bản của mình               | `ecies.test.js` "Nghiệm thu 3"                                                              |
| 4   | Giải mã 50 tin dưới 200 ms                                          | `acceptance.test.js` (thực đo khoảng 10–20 ms)                                              |
| 5   | Thư mục này không dùng bộ nhớ lưu bền nào của trình duyệt           | `acceptance.test.js` đọc mọi file trong thư mục, tìm cả ba tên (không phân biệt hoa thường) |

**Fixture dùng chung với M05:** `shared/fixtures/cryptoFixture.json`, sinh bằng `node client/scripts/generateCryptoFixture.mjs`.

- Test client mở lại được bằng mật khẩu fixture.
- `server/test/cryptoFixture.test.js` cho fixture qua đúng schema zod của M02 và M05, và kiểm server tính ra cùng `formHash`, `reasonHash`.

## Khác với tài liệu

- **`encryptForLeader` có thêm tham số `taskId`**, vì `info` của HKDF là `submission:{taskId}`.
- **File dùng IV cố định 12 byte 0, không lưu IV.** An toàn vì mỗi khóa file sinh mới và chỉ mã hóa đúng một file. Nhờ vậy bản mã dài đúng bằng file gốc + 16 byte, vừa giới hạn 10 MB + 16 của server.
- **`decryptFile` có thêm tham số `mimeType`** (lấy từ `encMeta`) để trình duyệt mở file đúng kiểu.
- **`keyStore` có thêm `forgetTaskKey`** để bỏ khóa khi nhiệm vụ kết thúc.
- **JWK khóa công khai chỉ giữ 4 trường** `kty, crv, x, y`, để cùng một khóa luôn ra cùng một chuỗi JSON.

## Giới hạn (mục 9.6)

- **Không có forward secrecy:** lộ khóa nhiệm vụ thì lộ toàn bộ chat của nhiệm vụ đó.
- **Server phân phối khóa công khai.** Biện pháp giảm thiểu là so dấu vân tay trực tiếp với nhau (SC05).
- **Code JavaScript do server cung cấp.** Server bị chiếm quyền thì code có thể bị sửa để lấy khóa.
- **`scanXss` chỉ để phát hiện và báo cáo**, không phải lớp chặn: không giải mã HTML entity. Lớp chặn chính là React hiện chữ bằng text node và CSP.

## Khóa ký hành động (A GĐ6, thay khóa ví của M07 GĐ11)

Bản rõ trước khi bọc bằng passphrase: `"TLS1"` (4 byte) ‖ độ dài khóa ECDH (2 byte) ‖ khóa ECDH PKCS8 ‖ khóa ký ECDSA PKCS8.

- Hai khóa độc lập: khóa ECDH để mã hóa, khóa ECDSA để ký mỗi hành động trên nhiệm vụ.
- Web Crypto hỗ trợ ECDSA P-256, nên khóa ký cũng là `CryptoKey` không xuất được. Điểm yếu cũ (khóa ví secp256k1 nằm dạng byte, script XSS đọc được) không còn.
- Bản mã kiểu cũ (chỉ PKCS8, hoặc `"TLW1"` có khóa ví) vẫn mở được khóa ECDH. Khi đó `signingKey = null`: đọc và chat được, nhưng không thao tác được.
