// Test M07 GĐ3: luồng 4 bước ghi blockchain (R06) và dịch lỗi MetaMask, contract (R05).
// Signer, contract và API đều là bản giả: kiểm thứ tự bước và cách xử lý lỗi, không cần MetaMask.
import { describe, test, expect, vi } from 'vitest';
import { Interface } from 'ethers';
import contractInfo from '@taskledger/shared/contract.json';
import { runChainAction } from '../../src/chain/chainAction.js';
import {
  translateChainError,
  isUserRejection,
  USER_REJECTED_MESSAGE,
  ChainError,
} from '../../src/chain/wallet.js';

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
      onStep,
      dependencies,
    });

    expect(onStep.mock.calls.map(call => call[0])).toEqual(['prepare', 'sign', 'mine', 'confirm']);
    expect(sentCalls).toEqual([['accept', [7]]]);
    expect(apiCalls).toEqual([['/tasks/task-1/confirm-tx', { txHash: TX_HASH, action: 'Accept' }]]);
    expect(result.confirmation.status).toBe('IN_PROGRESS');
  });

  test('R05: từ chối trong MetaMask (4001) thì báo đúng câu và KHÔNG gọi confirm-tx', async () => {
    const { dependencies, apiCalls } = createFakeDependencies({ sendError: { code: 'ACTION_REJECTED' } });
    const error = await runChainAction({
      expectedWallet: '0xabc',
      action: 'Accept',
      prepare: prepareAccept,
      dependencies,
    }).catch(caught => caught);
    expect(error).toBeInstanceOf(ChainError);
    expect(error.code).toBe('REJECTED');
    expect(error.message).toBe(USER_REJECTED_MESSAGE);
    expect(apiCalls).toEqual([]);
  });

  test('sai ví (kiểm trước khi lưu gì lên server): dừng ngay, không gọi prepare', async () => {
    const { dependencies } = createFakeDependencies();
    dependencies.getSigner = async () => {
      throw new ChainError('WALLET_MISMATCH', 'Ví đang chọn khác ví đã liên kết.');
    };
    const prepare = vi.fn(prepareAccept);
    await expect(
      runChainAction({ expectedWallet: '0xabc', action: 'Accept', prepare, dependencies }),
    ).rejects.toThrow('Ví đang chọn khác ví đã liên kết.');
    expect(prepare).not.toHaveBeenCalled();
  });

  test('giao dịch đã lên chain nhưng confirm-tx lỗi: báo đừng ký lại (listener sẽ tự cập nhật)', async () => {
    const { dependencies } = createFakeDependencies({ confirmError: { code: 'ERR_NETWORK' } });
    const error = await runChainAction({
      expectedWallet: '0xabc',
      action: 'Accept',
      prepare: prepareAccept,
      dependencies,
    }).catch(caught => caught);
    expect(error.code).toBe('CONFIRM');
    expect(error.message).toContain('Đừng ký lại');
  });
});

describe('translateChainError (R05)', () => {
  test('nhận ra từ chối dù lỗi bọc nhiều lớp', () => {
    expect(isUserRejection({ code: 4001 })).toBe(true);
    expect(isUserRejection({ info: { error: { code: 4001 } } })).toBe(true);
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
