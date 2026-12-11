// Test M04 GĐ2: liên kết ví bằng chữ ký (GET /wallet/nonce, POST /wallet/link), tiêu chí nghiệm thu 4.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { Wallet, parseEther } from 'ethers';
import { testApp as app } from './helpers.js';
import { pool, ping, query } from '../src/db/pool.js';
import { provider, contract } from '../src/chain/provider.js';
import { createSession } from '../src/auth/session.js';
import { buildWalletLinkMessage } from '../src/routes/wallet.js';
import { startTestChain } from './chainHelpers.js';

const isDatabaseUp = await ping();
const skip = !isDatabaseUp && 'MySQL chưa chạy';
const RUN_ID = Date.now().toString(36);
let userCounter = 0;
let testChain;

before(async () => {
  if (isDatabaseUp) testChain = await startTestChain();
});

after(async () => {
  if (isDatabaseUp) await query('DELETE FROM users WHERE username LIKE ?', ['m04w\\_%']);
  await testChain?.stop();
  provider.destroy();
  await pool.end();
});

/** Tài khoản đã xong thiết lập, có phiên đăng nhập, chưa có ví (trừ khi truyền walletAddress). */
async function createLoggedInUser({ role = 'STAFF', clearance = 2, walletAddress = null } = {}) {
  const user = { id: randomUUID(), username: `m04w_${RUN_ID}${userCounter++}` };
  await query(
    "INSERT INTO users (id, username, display_name, password_hash, must_change_password, totp_enabled, role, clearance, wallet_address) VALUES (?, ?, 'Người thử liên kết ví', 'chua-dung-toi', FALSE, TRUE, ?, ?, ?)",
    [user.id, user.username, role, clearance, walletAddress],
  );
  const session = await createSession(user.id);
  user.cookie = `tl_at=${session.access}`;
  return user;
}

const requestNonce = user => request(app).get('/api/v1/wallet/nonce').set('Cookie', user.cookie);
const postLink = (user, body) =>
  request(app).post('/api/v1/wallet/link').set('Cookie', user.cookie).send(body);

/**
 * Làm đủ 2 bước như trình duyệt: xin nonce, ký thông điệp server trả về bằng `signingWallet`.
 * Wallet.createRandom() là một ví mới tinh: ký thông điệp không cần tiền, không cần gửi giao dịch.
 */
async function signLinkMessage(user, signingWallet) {
  const nonceResponse = await requestNonce(user);
  assert.equal(nonceResponse.status, 200);
  return {
    nonce: nonceResponse.body.nonce,
    signature: await signingWallet.signMessage(nonceResponse.body.message),
  };
}

test(
  'GET /wallet/nonce: nonce 16 byte (32 hex), thông điệp đúng mục 10.1, sống 5 phút',
  { skip },
  async () => {
    const user = await createLoggedInUser();
    const response = await requestNonce(user);

    assert.equal(response.status, 200);
    assert.match(response.body.nonce, /^[0-9a-f]{32}$/);
    assert.equal(
      response.body.message,
      `Liên kết ví với tài khoản ${user.username} trên TaskLedger. Nonce: ${response.body.nonce}`,
    );
    assert.equal(response.body.expiresInSeconds, 300);
    assert.equal(response.headers['cache-control'], 'no-store');
    // Hai lần xin là hai nonce khác nhau.
    assert.notEqual((await requestNonce(user)).body.nonce, response.body.nonce);
  },
);

test('Quản trị viên không liên kết ví được (403); chưa đăng nhập thì 401', { skip }, async () => {
  const admin = await createLoggedInUser({ role: 'ADMIN', clearance: null });
  assert.equal((await requestNonce(admin)).status, 403);
  assert.equal((await request(app).get('/api/v1/wallet/nonce')).status, 401);
});

test(
  'liên kết đúng: lưu ví chữ thường, ghi WALLET_LINKED, contract nhận vai trò và cấp mật',
  { skip },
  async () => {
    const user = await createLoggedInUser({ role: 'LEADER', clearance: 3 });
    const signingWallet = Wallet.createRandom();
    const { signature } = await signLinkMessage(user, signingWallet);

    // Gửi địa chỉ dạng checksum (hoa thường lẫn lộn) như ethers trả về: server vẫn nhận.
    const response = await postLink(user, { address: signingWallet.address, signature });

    assert.equal(response.status, 200);
    const lowercaseAddress = signingWallet.address.toLowerCase();
    assert.equal(response.body.wallet, lowercaseAddress);
    assert.match(response.body.chainTxHash, /^0x[0-9a-f]{64}$/);

    const [savedUser] = await query('SELECT wallet_address FROM users WHERE id = ?', [user.id]);
    assert.equal(savedUser.wallet_address, lowercaseAddress);

    const logRows = await query(
      "SELECT target FROM access_logs WHERE user_id = ? AND event = 'WALLET_LINKED'",
      [user.id],
    );
    assert.deepEqual(
      logRows.map(logRow => logRow.target),
      [lowercaseAddress],
    );

    assert.equal(await contract.roleOf(signingWallet.address), 1n); // Leader
    assert.equal(await contract.clearanceOf(signingWallet.address), 3n);
  },
);

test('nonce chỉ dùng một lần: gửi lại đúng chữ ký vừa dùng thì 400 NONCE_EXPIRED', { skip }, async () => {
  const user = await createLoggedInUser();
  const signingWallet = Wallet.createRandom();
  const { signature } = await signLinkMessage(user, signingWallet);

  assert.equal((await postLink(user, { address: signingWallet.address, signature })).status, 200);
  const replayResponse = await postLink(user, { address: signingWallet.address, signature });
  assert.equal(replayResponse.status, 400);
  assert.equal(replayResponse.body.error.code, 'NONCE_EXPIRED');
});

test(
  'khai ví của người khác (ký bằng ví A, khai địa chỉ ví B): 400 BAD_SIGNATURE, nonce mất luôn',
  { skip },
  async () => {
    const user = await createLoggedInUser();
    const ownWallet = Wallet.createRandom();
    const victimWallet = Wallet.createRandom();
    const { signature } = await signLinkMessage(user, ownWallet);

    const response = await postLink(user, { address: victimWallet.address, signature });
    assert.equal(response.status, 400);
    assert.equal(response.body.error.code, 'BAD_SIGNATURE');

    // Nonce đã bị dùng ở lần thử sai: gửi lại chữ ký đúng cũng không được, phải xin nonce mới.
    const retryResponse = await postLink(user, { address: ownWallet.address, signature });
    assert.equal(retryResponse.body.error.code, 'NONCE_EXPIRED');
  },
);

test('chữ ký cho tài khoản khác (đúng nonce nhưng sai username) bị từ chối', { skip }, async () => {
  const user = await createLoggedInUser();
  const signingWallet = Wallet.createRandom();
  const { nonce } = await signLinkMessage(user, signingWallet);
  // Kẻ tấn công lừa người dùng ký thông điệp của tài khoản "attacker" với nonce này.
  const signatureForOtherAccount = await signingWallet.signMessage(buildWalletLinkMessage('attacker', nonce));

  const response = await postLink(user, {
    address: signingWallet.address,
    signature: signatureForOtherAccount,
  });
  assert.equal(response.body.error.code, 'BAD_SIGNATURE');
});

test('nonce quá 5 phút thì 400 NONCE_EXPIRED', { skip }, async () => {
  const user = await createLoggedInUser();
  const signingWallet = Wallet.createRandom();
  const { nonce, signature } = await signLinkMessage(user, signingWallet);
  // Giả lập 5 phút đã trôi qua.
  await query('UPDATE wallet_nonces SET expires_at = UTC_TIMESTAMP(3) - INTERVAL 1 SECOND WHERE nonce = ?', [
    nonce,
  ]);

  const response = await postLink(user, { address: signingWallet.address, signature });
  assert.equal(response.body.error.code, 'NONCE_EXPIRED');
});

test('xin nonce mới thì chữ ký theo nonce cũ hết tác dụng', { skip }, async () => {
  const user = await createLoggedInUser();
  const signingWallet = Wallet.createRandom();
  const { signature: signatureForOldNonce } = await signLinkMessage(user, signingWallet);
  await requestNonce(user); // bấm "liên kết ví" lần nữa

  const response = await postLink(user, { address: signingWallet.address, signature: signatureForOldNonce });
  assert.equal(response.body.error.code, 'BAD_SIGNATURE');
});

test('Nghiệm thu 4: liên kết ví đã thuộc tài khoản khác thì 409 WALLET_TAKEN', { skip }, async () => {
  const sharedWallet = Wallet.createRandom();
  await createLoggedInUser({ walletAddress: sharedWallet.address.toLowerCase() });
  const secondUser = await createLoggedInUser();

  const { signature } = await signLinkMessage(secondUser, sharedWallet);
  const response = await postLink(secondUser, { address: sharedWallet.address, signature });

  assert.equal(response.status, 409);
  assert.equal(response.body.error.code, 'WALLET_TAKEN');
  const [savedUser] = await query('SELECT wallet_address FROM users WHERE id = ?', [secondUser.id]);
  assert.equal(savedUser.wallet_address, null);
});

test(
  'Nghiệm thu 4: hai tài khoản liên kết cùng một ví cùng lúc: chỉ một tài khoản được',
  { skip },
  async () => {
    const sharedWallet = Wallet.createRandom();
    const firstUser = await createLoggedInUser();
    const secondUser = await createLoggedInUser();
    const firstSigned = await signLinkMessage(firstUser, sharedWallet);
    const secondSigned = await signLinkMessage(secondUser, sharedWallet);

    const responses = await Promise.all([
      postLink(firstUser, { address: sharedWallet.address, signature: firstSigned.signature }),
      postLink(secondUser, { address: sharedWallet.address, signature: secondSigned.signature }),
    ]);

    assert.deepEqual(responses.map(response => response.status).sort(), [200, 409]);
  },
);

test('đã có ví khác thì 409 WALLET_ALREADY_LINKED; liên kết lại đúng ví cũ thì được', { skip }, async () => {
  const currentWallet = Wallet.createRandom();
  const user = await createLoggedInUser({ walletAddress: currentWallet.address.toLowerCase() });

  const otherWallet = Wallet.createRandom();
  const otherSigned = await signLinkMessage(user, otherWallet);
  const changeResponse = await postLink(user, {
    address: otherWallet.address,
    signature: otherSigned.signature,
  });
  assert.equal(changeResponse.status, 409);
  assert.equal(changeResponse.body.error.code, 'WALLET_ALREADY_LINKED');

  // Gửi lại đúng ví đang gắn (ví dụ lần trước chain lỗi 503): được, và ghi lại lên chain.
  const sameSigned = await signLinkMessage(user, currentWallet);
  const relinkResponse = await postLink(user, {
    address: currentWallet.address,
    signature: sameSigned.signature,
  });
  assert.equal(relinkResponse.status, 200);
  assert.equal(await contract.roleOf(currentWallet.address), 2n); // Staff
});

test(
  'M07 GĐ12: ví mới (0 ETH) được nạp 1 ETH thử làm gas khi liên kết; liên kết lại không nạp chồng',
  { skip },
  async () => {
    const user = await createLoggedInUser({ role: 'LEADER', clearance: 3 });
    const browserWallet = Wallet.createRandom(); // giống ví sinh trong trình duyệt: số dư 0
    assert.equal(await provider.getBalance(browserWallet.address), 0n);

    const firstSigned = await signLinkMessage(user, browserWallet);
    const firstResponse = await postLink(user, {
      address: browserWallet.address,
      signature: firstSigned.signature,
    });
    assert.equal(firstResponse.status, 200);
    assert.equal(firstResponse.body.gasFunded, true);
    assert.equal(await provider.getBalance(browserWallet.address), parseEther('1'));

    const secondSigned = await signLinkMessage(user, browserWallet);
    const secondResponse = await postLink(user, {
      address: browserWallet.address,
      signature: secondSigned.signature,
    });
    assert.equal(secondResponse.status, 200);
    assert.equal(secondResponse.body.gasFunded, false, 'số dư đã đủ thì không nạp thêm');
    assert.equal(await provider.getBalance(browserWallet.address), parseEther('1'));

    // Ví vừa nạp gas tự gửi được giao dịch: không cần tiện ích ví hay tài khoản Hardhat có sẵn tiền.
    const connectedWallet = browserWallet.connect(provider);
    const selfTransfer = await connectedWallet.sendTransaction({ to: browserWallet.address, value: 1n });
    assert.equal((await selfTransfer.wait()).status, 1);
  },
);

test('body sai định dạng hoặc thừa trường thì 400 VALIDATION_ERROR', { skip }, async () => {
  const user = await createLoggedInUser();
  const signingWallet = Wallet.createRandom();
  const { signature } = await signLinkMessage(user, signingWallet);

  for (const badBody of [
    { address: 'khong-phai-dia-chi', signature },
    { address: signingWallet.address, signature: '0x1234' },
    { address: signingWallet.address, signature, userId: randomUUID() }, // không cho chỉ định tài khoản
  ]) {
    const response = await postLink(user, badBody);
    assert.equal(response.status, 400);
    assert.equal(response.body.error.code, 'VALIDATION_ERROR');
  }
});
