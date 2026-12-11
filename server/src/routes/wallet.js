// Liên kết ví với tài khoản (M04-R03, mục 10.1, US-04). Từ M07 GĐ12 ví sinh trong trình duyệt, không dùng MetaMask.
//
// Vì sao phải ký: chỉ gửi địa chỉ ví thì ai cũng khai được ví của người khác (địa chỉ ví là công khai).
// Ký một thông điệp chứa nonce chứng minh người gửi đang GIỮ khóa bí mật của ví đó. Server không bao
// giờ thấy khóa bí mật, chỉ dùng ethers.verifyMessage để tính ra địa chỉ đã ký rồi so.
//
// Luồng:
//   1. GET  /wallet/nonce  → server cấp nonce 16 byte, sống 5 phút.
//   2. Trình duyệt ký bằng khóa ví của người dùng (mở bằng passphrase) thông điệp "Liên kết ví với tài khoản {username} trên TaskLedger.
//      Nonce: {nonce}" (personal_sign).
//   3. POST /wallet/link { address, signature } → server kiểm chữ ký, gắn ví, gọi syncMember để ghi
//      vai trò và cấp mật lên contract, rồi nạp ETH thử làm phí gas (chỉ chain local).
//      Xong bước này người dùng mới ký được giao dịch nhiệm vụ.
import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import { verifyMessage } from 'ethers';
import { z } from 'zod';
import { ROLE } from '@taskledger/shared';
import { requireAuth, requireRole, asyncHandler, httpError, logAccess } from '../auth/index.js';
import {
  insertWalletNonce,
  claimLatestWalletNonce,
  WALLET_NONCE_LIFETIME_SECONDS,
} from '../db/walletNonces.js';
import { linkWalletToUser } from '../db/users.js';
import { integrations } from '../integrations/index.js';

export const walletRouter = Router();

// Quản trị viên không có ví: không giao, không làm nhiệm vụ, nên không có gì để ký trên chain.
walletRouter.use(requireAuth, requireRole(ROLE.LEADER, ROLE.STAFF));

/**
 * Thông điệp người dùng ký, đúng từng chữ ở mục 10.1. Có username để chữ ký của tài khoản này
 * không dùng được cho tài khoản khác; có nonce để không phát lại được.
 */
export const buildWalletLinkMessage = (username, nonce) =>
  `Liên kết ví với tài khoản ${username} trên TaskLedger. Nonce: ${nonce}`;

walletRouter.get(
  '/nonce',
  asyncHandler(async (req, res) => {
    // 16 byte ngẫu nhiên từ bộ sinh số an toàn mật mã, viết dạng hex (32 ký tự, vừa cột CHAR(32)).
    const nonce = randomBytes(16).toString('hex');
    await insertWalletNonce(req.user.id, nonce);
    res.set('Cache-Control', 'no-store');
    res.json({
      nonce,
      // Trả luôn thông điệp cần ký, để trình duyệt khỏi tự ghép (ghép lệch một dấu cách là sai chữ ký).
      message: buildWalletLinkMessage(req.user.username, nonce),
      expiresInSeconds: WALLET_NONCE_LIFETIME_SECONDS,
    });
  }),
);

const linkWalletSchema = z
  .object({
    address: z.string().regex(/^0x[0-9a-fA-F]{40}$/, 'Địa chỉ ví không hợp lệ.'),
    // Chữ ký ECDSA của Ethereum: 65 byte (r, s, v) = 130 ký tự hex.
    signature: z.string().regex(/^0x[0-9a-fA-F]{130}$/, 'Chữ ký không hợp lệ.'),
  })
  .strict();

walletRouter.post(
  '/link',
  asyncHandler(async (req, res) => {
    const parsedBody = linkWalletSchema.safeParse(req.body);
    if (!parsedBody.success) {
      throw httpError(400, 'VALIDATION_ERROR', parsedBody.error.issues[0].message);
    }
    // Lưu ví dạng chữ thường như cột wallet_address quy định. Ví có thể gửi dạng hoa thường
    // lẫn lộn (checksum); không đưa về một dạng thì cùng một ví có thể lọt qua UNIQUE hai lần.
    const walletAddress = parsedBody.data.address.toLowerCase();

    // Lấy nonce TRƯỚC khi kiểm chữ ký: mỗi nonce chỉ được thử đúng một lần, ký sai cũng mất nonce.
    const nonce = await claimLatestWalletNonce(req.user.id);
    if (!nonce) {
      throw httpError(400, 'NONCE_EXPIRED', 'Mã liên kết đã hết hạn hoặc đã dùng. Hãy bắt đầu lại.');
    }

    let signerAddress;
    try {
      signerAddress = verifyMessage(
        buildWalletLinkMessage(req.user.username, nonce),
        parsedBody.data.signature,
      );
    } catch {
      throw httpError(400, 'BAD_SIGNATURE', 'Chữ ký không hợp lệ.');
    }
    // verifyMessage luôn trả về MỘT địa chỉ, kể cả khi thông điệp bị sửa (khi đó là một địa chỉ lạ).
    // Vì vậy bắt buộc so với địa chỉ người dùng khai: khác nhau nghĩa là chữ ký không phải của ví này.
    if (signerAddress.toLowerCase() !== walletAddress) {
      throw httpError(400, 'BAD_SIGNATURE', 'Chữ ký không khớp với địa chỉ ví.');
    }

    const linkResult = await linkWalletToUser(req.user.id, walletAddress);
    if (linkResult === 'WALLET_TAKEN') {
      throw httpError(409, 'WALLET_TAKEN', 'Ví này đã được liên kết với một tài khoản khác.');
    }
    if (linkResult === 'HAS_OTHER_WALLET') {
      throw httpError(
        409,
        'WALLET_ALREADY_LINKED',
        'Tài khoản đã liên kết một ví khác. Liên hệ Quản trị viên để đổi ví.',
      );
    }

    await logAccess(
      'WALLET_LINKED',
      { userId: req.user.id, username: req.user.username, targetId: walletAddress },
      req,
    );

    // Ghi lên contract SAU khi đã lưu database. Lỗi chain thì báo 503: ví đã lưu, người dùng liên kết
    // lại cùng ví này là gọi syncMember lần nữa (linkWalletToUser cho phép gửi lại đúng ví đã gắn).
    const syncResult = await integrations.syncMember(req.user.id);
    // Ví sinh trong trình duyệt bắt đầu với 0 ETH: nạp gas để người dùng ký được giao dịch ngay (chỉ
    // chain local). Gọi lại khi liên kết lại cùng ví thì hàm tự bỏ qua nếu số dư đã đủ.
    const fundResult = await integrations.fundWalletForGas(walletAddress);
    res.json({
      wallet: walletAddress,
      chainTxHash: syncResult.txHash ?? null,
      gasFunded: fundResult.funded,
    });
  }),
);
