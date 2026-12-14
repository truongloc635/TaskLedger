// Khóa ký của SERVER (A GĐ7): ký biên nhận cho từng hành động và ký mốc neo của chuỗi nhật ký.
//
// Lưu ở đâu, vì sao:
//   - Một file PEM (PKCS8) trên máy chạy server, mặc định server/keys/server-signing-key.pem, đã
//     .gitignore. KHÔNG lưu trong MySQL: mục đích của biên nhận là chống người nắm database viết lại
//     lịch sử, nếu khóa nằm luôn trong database thì người đó ký lại được biên nhận mới cho khớp.
//   - Chưa có file thì tự sinh ở lần chạy đầu (quyền 600: chỉ tài khoản chạy server đọc được). Đồ án
//     chạy một máy nên vậy là đủ; hệ thống thật sẽ để khóa trong HSM hoặc dịch vụ quản lý khóa.
//   - Mất file là mất khóa: biên nhận cũ vẫn kiểm được bằng khóa công khai người dùng đã lưu, nhưng
//     server sẽ ký bằng khóa mới với mã khóa (keyId) khác, trình duyệt sẽ báo "khóa server đã đổi".
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { serverKeyIdFor } from '@taskledger/shared';
import { config } from '../../../platform/config.js';

let loadedKey = null; // nạp một lần, dùng lại cho mọi lần ký

/** Đọc file khóa; chưa có thì sinh và ghi. */
function readOrCreatePrivateKeyPem(keyFile) {
  try {
    return readFileSync(keyFile, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  mkdirSync(path.dirname(keyFile), { recursive: true });
  try {
    // flag 'wx': chỉ ghi nếu file CHƯA tồn tại. Hai tiến trình cùng khởi động (server và test) mà cùng
    // sinh khóa thì chỉ một bên ghi được; bên kia đọc lại khóa của bên thắng thay vì ghi đè.
    writeFileSync(keyFile, privateKeyPem, { mode: 0o600, flag: 'wx' });
    return privateKeyPem;
  } catch (error) {
    if (error.code === 'EEXIST') return readFileSync(keyFile, 'utf8');
    throw error;
  }
}

/** { privateKey, publicKeyJwk, keyId } của server. */
export async function getServerSigningKey() {
  if (!loadedKey) {
    const privateKey = createPrivateKey(readOrCreatePrivateKeyPem(config.serverSigningKeyFile));
    const { crv, kty, x, y } = createPublicKey(privateKey).export({ format: 'jwk' });
    const publicKeyJwk = { crv, kty, x, y };
    loadedKey = { privateKey, publicKeyJwk, keyId: await serverKeyIdFor(publicKeyJwk) };
  }
  return loadedKey;
}

/** Ký một câu (chuỗi JSON chuẩn) bằng khóa server: chữ ký r ‖ s, Base64, giống dạng Web Crypto. */
export async function signWithServerKey(statement) {
  const { privateKey } = await getServerSigningKey();
  return sign('sha256', Buffer.from(statement, 'utf8'), {
    key: privateKey,
    dsaEncoding: 'ieee-p1363',
  }).toString('base64');
}

/** Kiểm một chữ ký của chính server (dùng khi Quản trị viên nạp lại mốc neo cũ). */
export async function isSignedByServerKey(statement, signatureBase64) {
  const { privateKey } = await getServerSigningKey();
  try {
    return verify(
      'sha256',
      Buffer.from(statement, 'utf8'),
      { key: createPublicKey(privateKey), dsaEncoding: 'ieee-p1363' },
      Buffer.from(signatureBase64, 'base64'),
    );
  } catch {
    return false;
  }
}
