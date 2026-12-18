// Kiểm thử khóa mã hóa của người dùng: PUT/GET /me/keys (M02-R10).
// Chạy trên MySQL thật. User thử tiền tố "m02k_".
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes, generateKeyPairSync } from 'node:crypto';
import request from 'supertest';
import { testApp as app } from './helpers.js';
import { pool, ping, query, queryIn } from './db.js';
import { createSession } from '../src/identity/infra/sessionStore.js';

const dbUp = await ping();
const skip = !dbUp && 'MySQL chưa chạy';
let seq = 0;

after(async () => {
  if (dbUp) await query('DELETE FROM users WHERE username LIKE ?', ['m02k\\_%']);
  await pool.end();
});

/** Tài khoản đã xong thiết lập, kèm cookie phiên thật. */
async function newUser({ role = 'STAFF', setupDone = true } = {}) {
  const u = { id: randomUUID(), username: 'm02k_' + Date.now().toString(36) + seq++ };
  await query(
    "INSERT INTO users (id, username, display_name, password_hash, must_change_password, totp_enabled, role, clearance) VALUES (?, ?, 'Người thử khóa', 'x', ?, ?, ?, ?)",
    [u.id, u.username, !setupDone, setupDone, role, role === 'ADMIN' ? null : 1],
  );
  u.cookie = `tl_at=${(await createSession(u.id)).access}`;
  return u;
}

/**
 * Khóa như trình duyệt gửi lên: khóa công khai JWK và từ A GĐ6 thêm khóa ký công khai (cặp ECDSA
 * P-256 riêng). A GĐ9: không còn khóa bí mật đã bọc, nó nằm lại trên thiết bị.
 */
function browserKeys() {
  const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const { publicKey: signingKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const { kty, crv, x, y } = signingKey.export({ format: 'jwk' });
  return {
    publicKey: { ...publicKey.export({ format: 'jwk' }), ext: true, key_ops: [] },
    signingPublicKey: { kty, crv, x, y },
  };
}

/** Bản bọc khóa bí mật đúng định dạng của trình duyệt (dùng để thử server có từ chối nhận không). */
const wrappedPrivateKey = () => ({
  ct: randomBytes(154).toString('base64'),
  iv: randomBytes(12).toString('base64'),
  salt: randomBytes(16).toString('base64'),
  iterations: 310_000,
});
const putKeys = (u, body) => request(app).put('/api/v1/me/keys').set('Cookie', u.cookie).send(body);
const getKeys = u => request(app).get('/api/v1/me/keys').set('Cookie', u.cookie);

test('đặt khóa lần đầu rồi đọc lại đúng như đã gửi', { skip }, async () => {
  const u = await newUser();
  assert.equal((await getKeys(u).expect(404)).body.error.code, 'KEYS_NOT_SET');
  const keys = browserKeys();
  await putKeys(u, keys).expect(201);
  assert.deepEqual((await getKeys(u).expect(200)).body, keys);
});

test('chỉ đặt được một lần: lần hai trả 409, khóa cũ giữ nguyên', { skip }, async () => {
  const u = await newUser();
  const first = browserKeys();
  await putKeys(u, first).expect(201);
  const res = await putKeys(u, browserKeys()).expect(409);
  assert.equal(res.body.error.code, 'KEYS_ALREADY_SET');
  assert.deepEqual((await getKeys(u)).body, first);
});

test('GET chỉ trả khóa của chính người gọi', { skip }, async () => {
  const [a, b] = [await newUser(), await newUser()];
  const [ka, kb] = [browserKeys(), browserKeys()];
  await putKeys(a, ka).expect(201);
  await putKeys(b, kb).expect(201);
  assert.deepEqual((await getKeys(a)).body, ka);
  assert.deepEqual((await getKeys(b)).body, kb);
});

test('từ chối khóa sai định dạng; gửi nhầm khóa BÍ MẬT cũng bị từ chối', { skip }, async () => {
  const u = await newUser();
  const ok = browserKeys();
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const p384 = generateKeyPairSync('ec', { namedCurve: 'P-384' }).publicKey.export({ format: 'jwk' });
  // Đổi một byte của y: vẫn đúng định dạng (32 byte base64url) nhưng điểm không nằm trên đường cong.
  // (Không đổi ký tự cuối: ký tự đó có 2 bit thừa bị bỏ qua khi giải mã, đổi có thể không đổi byte nào.)
  const yBytes = Buffer.from(ok.publicKey.y, 'base64url');
  yBytes[31] ^= 0x01;
  const offCurve = { ...ok.publicKey, y: yBytes.toString('base64url') };
  const bad = [
    { ...ok, publicKey: privateKey.export({ format: 'jwk' }) }, // có trường d
    { ...ok, publicKey: p384 },
    { ...ok, publicKey: { ...ok.publicKey, kty: 'RSA' } },
    { ...ok, extra: 1 },
    { publicKey: ok.publicKey }, // A GĐ6: thiếu khóa ký
    { ...ok, signingPublicKey: privateKey.export({ format: 'jwk' }) }, // khóa ký BÍ MẬT gửi nhầm
  ];
  for (const body of bad) await putKeys(u, body).expect(400);
  const res = await putKeys(u, { ...ok, publicKey: offCurve }).expect(400);
  assert.equal(res.body.error.code, 'INVALID_PUBLIC_KEY');
  // Dùng chung một cặp cho mã hóa và ký: từ chối (mỗi việc một khóa riêng).
  const sameKey = await putKeys(u, { ...ok, signingPublicKey: ok.publicKey }).expect(400);
  assert.equal(sameKey.body.error.code, 'SAME_KEY');
  await getKeys(u).expect(404); // không lần nào ghi được
});

test('Quản trị viên không có khóa mã hóa: 403', { skip }, async () => {
  const admin = await newUser({ role: 'ADMIN' });
  assert.equal((await getKeys(admin).expect(403)).body.error.code, 'FORBIDDEN');
  await putKeys(admin, browserKeys()).expect(403);
});

test('chưa xong thiết lập: 403 SETUP_REQUIRED; chưa đăng nhập: 401', { skip }, async () => {
  const u = await newUser({ setupDone: false });
  assert.equal((await putKeys(u, browserKeys()).expect(403)).body.error.code, 'SETUP_REQUIRED');
  await request(app).get('/api/v1/me/keys').expect(401);
});

test('Lãnh đạo cũng đặt được khóa', { skip }, async () => {
  const leader = await newUser({ role: 'LEADER' });
  await putKeys(leader, browserKeys()).expect(201);
});

test('A GĐ9: server không nhận giữ khóa bí mật đã bọc, GET không trả khóa bí mật', { skip }, async () => {
  const u = await newUser();
  const keys = browserKeys();
  // Trình duyệt cũ (trước GĐ9) gửi kèm bản bọc: từ chối cả yêu cầu, không ghi gì.
  await putKeys(u, { ...keys, encPrivateKey: wrappedPrivateKey() }).expect(400);
  await getKeys(u).expect(404);
  await putKeys(u, keys).expect(201);
  const body = (await getKeys(u).expect(200)).body;
  assert.deepEqual(Object.keys(body).sort(), ['publicKey', 'signingPublicKey']);
  // Cột enc_private_key đã bị xóa khỏi bảng (database/06): server không còn chỗ để giữ.
  const columns = await queryIn(
    'identity',
    "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'enc_private_key'",
  );
  assert.equal(columns.length, 0);
});
