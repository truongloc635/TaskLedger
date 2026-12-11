// Test M07 GĐ3, GĐ13: luồng 4 bước ghi blockchain (R06), nút Ký/Từ chối, dịch lỗi contract (R05),
// ví trong trình duyệt (thay MetaMask). Contract và API là bản giả: kiểm thứ tự bước và cách xử lý lỗi.
import { describe, test, expect, vi } from 'vitest';
import { Interface, Wallet, verifyMessage } from 'ethers';
import contractInfo from '@taskledger/shared/contract.json';
import { runChainAction } from '../../src/chain/chainAction.js';
import {
  translateChainError,
  isUserRejection,
  USER_REJECTED_MESSAGE,
  ChainError,
  getSigner,
  walletAddressFromKey,
  currentWalletAddress,
  linkBrowserWallet,
} from '../../src/chain/wallet.js';
import { keyStore, generateWalletKey } from '../../src/crypto/index.js';

const approveAlways = async () => true;

const TX_HASH = '0x' + 'ab'.repeat(32);

/** Bộ phụ thuộc giả: contract trả một giao dịch thành công, API ghi lại các lần gọi. */
function createFakeDependencies({ sendError, receiptStatus = 1, confirmError } = {}) {
  const apiCalls = [];
  const sentCalls = [];
  return {
    apiCalls,
    sentCalls,
    dependencies: {
      getSigner: async () => ({ fake: 'signer' }),
      taskLedgerWithSigner: () =>
        new Proxy(
          {},
          {
            get:
              (_target, method) =>
              async (...args) => {
                sentCalls.push([method, args]);
                if (sendError) throw sendError;
                return { hash: TX_HASH, wait: async () => ({ status: receiptStatus }) };
              },
          },
        ),
      api: {
        post: async (url, body) => {
          apiCalls.push([url, body]);
          if (confirmError) throw confirmError;
          return { data: { applied: true, status: 'IN_PROGRESS' } };
        },
      },
    },
  };
}

const prepareAccept = async () => ({ taskId: 'task-1', method: 'accept', args: [7] });

describe('runChainAction (R06)', () => {
  test('đi đúng 4 bước: chuẩn bị, ký, chờ block, gửi txHash tới confirm-tx', async () => {
    const { dependencies, apiCalls, sentCalls } = createFakeDependencies();
    const onStep = vi.fn();

    const result = await runChainAction({
      expectedWallet: '0xabc',
      action: 'Accept',
      prepare: prepareAccept,
      approveSignature: approveAlways,
      onStep,
      dependencies,
    });

    expect(onStep.mock.calls.map(call => call[0])).toEqual(['prepare', 'sign', 'mine', 'confirm']);
    expect(sentCalls).toEqual([['accept', [7]]]);
    expect(apiCalls).toEqual([['/tasks/task-1/confirm-tx', { txHash: TX_HASH, action: 'Accept' }]]);
    expect(result.confirmation.status).toBe('IN_PROGRESS');
  });

  test('R05: bấm Từ chối thì KHÔNG ký, KHÔNG gửi giao dịch, KHÔNG gọi confirm-tx', async () => {
    const { dependencies, apiCalls, sentCalls } = createFakeDependencies();
    const approveSignature = vi.fn(async () => false);
    const error = await runChainAction({
      expectedWallet: '0xabc',
      action: 'Accept',
      prepare: prepareAccept,
      approveSignature,
      dependencies,
    }).catch(caught => caught);
    expect(error).toBeInstanceOf(ChainError);
    expect(error.code).toBe('REJECTED');
    expect(error.message).toBe(USER_REJECTED_MESSAGE);
    // Người dùng được xem đúng hàm và tham số trước khi quyết định.
    expect(approveSignature).toHaveBeenCalledWith({ method: 'accept', args: [7] });
    expect(sentCalls).toEqual([]);
    expect(apiCalls).toEqual([]);
  });

  test('GĐ13: không truyền approveSignature thì lỗi ngay, không bao giờ ký ngầm', async () => {
    const { dependencies, sentCalls } = createFakeDependencies();
    await expect(
      runChainAction({ expectedWallet: '0xabc', action: 'Accept', prepare: prepareAccept, dependencies }),
    ).rejects.toBeInstanceOf(TypeError);
    expect(sentCalls).toEqual([]);
  });

  test('chỉ gửi giao dịch SAU khi người dùng bấm Ký', async () => {
    const { dependencies, sentCalls } = createFakeDependencies();
    let approve;
    const running = runChainAction({
      expectedWallet: '0xabc',
      action: 'Accept',
      prepare: prepareAccept,
      approveSignature: () => new Promise(resolve => (approve = resolve)),
      dependencies,
    });
    await vi.waitFor(() => expect(approve).toBeTypeOf('function'));
    expect(sentCalls).toEqual([]); // đang chờ người dùng: chưa có gì được gửi
    approve(true);
    await running;
    expect(sentCalls).toEqual([['accept', [7]]]);
  });

  test('sai ví (kiểm trước khi lưu gì lên server): dừng ngay, không gọi prepare', async () => {
    const { dependencies } = createFakeDependencies();
    dependencies.getSigner = async () => {
      throw new ChainError('WALLET_MISMATCH', 'Ví đang chọn khác ví đã liên kết.');
    };
    const prepare = vi.fn(prepareAccept);
    await expect(
      runChainAction({
        expectedWallet: '0xabc',
        action: 'Accept',
        prepare,
        approveSignature: approveAlways,
        dependencies,
      }),
    ).rejects.toThrow('Ví đang chọn khác ví đã liên kết.');
    expect(prepare).not.toHaveBeenCalled();
  });

  test('giao dịch đã lên chain nhưng confirm-tx lỗi: báo đừng ký lại (listener sẽ tự cập nhật)', async () => {
    const { dependencies } = createFakeDependencies({ confirmError: { code: 'ERR_NETWORK' } });
    const error = await runChainAction({
      expectedWallet: '0xabc',
      action: 'Accept',
      prepare: prepareAccept,
      approveSignature: approveAlways,
      dependencies,
    }).catch(caught => caught);
    expect(error.code).toBe('CONFIRM');
    expect(error.message).toContain('Đừng ký lại');
  });
});

describe('translateChainError (R05)', () => {
  test('nhận ra từ chối (mã REJECTED của hộp thoại ký)', () => {
    expect(isUserRejection({ code: 'REJECTED' })).toBe(true);
    expect(isUserRejection({ code: 'SEND' })).toBe(false);
    expect(translateChainError({ code: 'ACTION_REJECTED' })).toBe(USER_REJECTED_MESSAGE);
  });

  test('custom error của contract (BadStatus, NotSubmitter) ra câu tiếng Việt', () => {
    const contractInterface = new Interface(contractInfo.abi);
    const badStatusData = contractInterface.encodeErrorResult('BadStatus', []);
    expect(translateChainError({ data: badStatusData })).toBe(
      'Nhiệm vụ đang ở trạng thái không cho phép thao tác này.',
    );
    const notSubmitterData = contractInterface.encodeErrorResult('NotSubmitter', []);
    expect(translateChainError({ info: { error: { data: notSubmitterData } } })).toBe(
      'Chỉ Người nộp của nhiệm vụ được làm việc này.',
    );
  });

  test('lỗi lạ thì ra câu chung, không lộ chi tiết kỹ thuật', () => {
    expect(translateChainError(new Error('could not coalesce error'))).toContain('Không gửi được giao dịch');
  });
});

describe('ví trong trình duyệt (GĐ13, thay MetaMask)', () => {
  test('chưa mở khóa ví thì getSigner báo WALLET_LOCKED', async () => {
    keyStore.clear();
    await expect(getSigner(null)).rejects.toMatchObject({ code: 'WALLET_LOCKED' });
    expect(currentWalletAddress()).toBeNull();
  });

  test('địa chỉ tính từ khóa ví khớp ethers; ví đã liên kết khác thì WALLET_MISMATCH', async () => {
    const walletKey = generateWalletKey();
    const expectedAddress = new Wallet('0x' + Buffer.from(walletKey).toString('hex')).address.toLowerCase();
    expect(walletAddressFromKey(walletKey)).toBe(expectedAddress);

    keyStore.setWalletPrivateKey(walletKey);
    expect(currentWalletAddress()).toBe(expectedAddress);
    const signer = await getSigner(expectedAddress.toUpperCase().replace('0X', '0x'));
    expect(signer.address.toLowerCase()).toBe(expectedAddress);
    await expect(getSigner('0x' + '11'.repeat(20))).rejects.toMatchObject({ code: 'WALLET_MISMATCH' });
    keyStore.clear();
  });

  test('linkBrowserWallet ký đúng thông điệp nonce của server bằng ví trong trình duyệt', async () => {
    const walletKey = generateWalletKey();
    keyStore.setWalletPrivateKey(walletKey);
    const posted = [];
    const fakeApi = {
      get: async url => {
        expect(url).toBe('/wallet/nonce');
        return { data: { message: 'Liên kết ví với tài khoản an.nv trên TaskLedger. Nonce: 00ff' } };
      },
      post: async (url, body) => {
        posted.push([url, body]);
        return { data: { wallet: body.address.toLowerCase(), gasFunded: true } };
      },
    };
    const result = await linkBrowserWallet({ apiClient: fakeApi });
    const [[url, body]] = posted;
    expect(url).toBe('/wallet/link');
    // Server kiểm bằng verifyMessage: chữ ký phải ra đúng địa chỉ ví trong trình duyệt.
    expect(
      verifyMessage(
        'Liên kết ví với tài khoản an.nv trên TaskLedger. Nonce: 00ff',
        body.signature,
      ).toLowerCase(),
    ).toBe(walletAddressFromKey(walletKey));
    expect(result.gasFunded).toBe(true);
    keyStore.clear();
  });
});
