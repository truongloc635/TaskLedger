// @vitest-environment jsdom
// Trang "Toàn vẹn nhật ký", mục 4 "Neo lên blockchain" (A GĐ3 microservice): hiện các mốc trên chain,
// bấm "Neo ngay" thì gọi server rồi tải lại bảng, bấm "Kiểm với chain" thì hiện kết quả, chain tắt thì
// báo lỗi thay vì trắng trang.
import { describe, test, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';

const apiGet = vi.fn();
const apiPost = vi.fn();
vi.mock('../../src/api/client.js', () => ({
  api: { get: (...args) => apiGet(...args), post: (...args) => apiPost(...args) },
  apiErrorMessage: error => error.response?.data?.error?.message ?? 'Lỗi',
}));
const { AdminIntegrityPage } = await import('../../src/pages/AdminIntegrityPage.jsx');

const hash = digit => '0x' + String(digit).repeat(64);
const overviewWith = anchors => ({
  chainId: 31337,
  blockNumber: 12,
  contractAddress: '0x' + 'c'.repeat(40),
  anchorCount: anchors.length,
  anchorIntervalMinutes: 10,
  anchors,
});
const anchorRow = index => ({
  index,
  lastEventId: index + 5,
  eventCount: index + 5,
  entryHash: hash(index + 1),
  txHash: hash(9),
  blockNumber: index + 3,
  anchoredAt: '2026-12-18T02:00:00.000Z',
});

afterEach(cleanup);
beforeEach(() => {
  apiGet.mockReset();
  apiPost.mockReset();
});

describe('AdminIntegrityPage: neo lên blockchain', () => {
  test('hiện mốc trên chain; Neo ngay gọi server rồi tải lại bảng', async () => {
    apiGet.mockResolvedValueOnce({ data: overviewWith([]) });
    render(<AdminIntegrityPage />);
    expect(await screen.findByText('Chưa có mốc nào trên chain.')).toBeTruthy();
    expect(screen.getByText(/tự động mỗi 10 phút/)).toBeTruthy();

    apiPost.mockResolvedValueOnce({ data: { anchored: true, message: 'Đã neo mốc #0: 5 dòng.' } });
    apiGet.mockResolvedValueOnce({ data: overviewWith([anchorRow(0)]) });
    fireEvent.click(screen.getByRole('button', { name: 'Neo ngay' }));

    expect(await screen.findByText('Đã neo mốc #0: 5 dòng.')).toBeTruthy();
    expect(apiPost).toHaveBeenCalledWith('/admin/ledger/anchor');
    expect(await screen.findByText('#5')).toBeTruthy(); // cột "Dòng cuối" của mốc vừa neo
  });

  test('Kiểm với chain: không khớp thì hiện dạng cảnh báo', async () => {
    apiGet.mockResolvedValueOnce({ data: overviewWith([anchorRow(0)]) });
    render(<AdminIntegrityPage />);
    await screen.findByText('#5');

    apiGet.mockResolvedValueOnce({ data: { ok: false, message: '1/1 mốc trên chain không khớp database.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Kiểm với chain' }));
    const note = await screen.findByText('1/1 mốc trên chain không khớp database.');
    expect(note.className).toContain('bad');
    expect(apiGet).toHaveBeenLastCalledWith('/admin/ledger/verify');
  });

  test('chain tắt: báo lỗi của server, các mục khác vẫn dùng được', async () => {
    apiGet.mockRejectedValueOnce({
      response: { data: { error: { message: 'Không kết nối được chain Anvil.' } } },
    });
    render(<AdminIntegrityPage />);
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('Không kết nối được chain Anvil.'),
    );
    expect(screen.getByRole('button', { name: 'Kiểm cả chuỗi' })).toBeTruthy();
  });
});
