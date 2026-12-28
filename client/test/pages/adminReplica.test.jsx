// @vitest-environment jsdom
// Trang "Bản sao phi tập trung" (A GĐ4 bản sao): hiện tình trạng node IPFS và các gói, bấm "Đóng gói
// ngay" thì gọi server rồi tải lại, cảnh báo khi chưa nối node nào, khi node tắt, khi có file mất và
// khi server dừng đóng gói vì rẽ nhánh.
import { describe, test, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';

const apiGet = vi.fn();
const apiPost = vi.fn();
vi.mock('../../src/api/client.js', () => ({
  api: { get: (...args) => apiGet(...args), post: (...args) => apiPost(...args) },
  apiErrorMessage: error => error.response?.data?.error?.message ?? 'Lỗi',
}));
const { AdminReplicaPage } = await import('../../src/pages/AdminReplicaPage.jsx');

const bundleRow = seq => ({
  seq,
  cid: `bafybei${'q'.repeat(40)}${seq}`,
  fromEventId: seq * 10 - 9,
  lastEventId: seq * 10,
  eventCount: seq * 10,
  sizeBytes: 270 * 1024,
  createdAt: '2026-12-28T04:00:00.000Z',
});
const statusWith = ({ bundles = [], peers = 1, available = true, notReplicated = 0 } = {}) => ({
  node: available
    ? { available: true, peerId: '12D3KooW' + 'x'.repeat(40), connectedPeers: peers }
    : { available: false, message: 'Không kết nối được node IPFS.' },
  bundles,
  chainHead: { eventCount: 10, lastEventId: 10 },
  eventsNotReplicated: notReplicated,
  intervalMinutes: 10,
});

afterEach(cleanup);
beforeEach(() => {
  apiGet.mockReset();
  apiPost.mockReset();
});

describe('AdminReplicaPage', () => {
  test('hiện số liệu và bảng gói; Đóng gói ngay gọi server rồi tải lại', async () => {
    apiGet.mockResolvedValueOnce({ data: statusWith({ bundles: [bundleRow(1)], notReplicated: 10 }) });
    render(<AdminReplicaPage />);
    expect(await screen.findByText('#1 – #10')).toBeTruthy();
    expect(screen.getByText(/Tự đóng gói mỗi 10 phút/)).toBeTruthy();
    expect(screen.queryByText('Chưa nối với node nào khác')).toBeNull();

    apiPost.mockResolvedValueOnce({
      data: {
        published: true,
        stoppedBy: null,
        fileProblems: [],
        message: 'Đã đưa 1 gói lên IPFS (số 2 tới 2).',
      },
    });
    apiGet.mockResolvedValueOnce({ data: statusWith({ bundles: [bundleRow(2), bundleRow(1)] }) });
    fireEvent.click(screen.getByRole('button', { name: 'Đóng gói ngay' }));

    expect(await screen.findByText('Đã đưa 1 gói lên IPFS (số 2 tới 2).')).toBeTruthy();
    expect(apiPost).toHaveBeenCalledWith('/admin/replica/publish');
    expect(await screen.findByText('#11 – #20')).toBeTruthy();
  });

  test('chưa nối node nào: cảnh báo gói chỉ nằm trên máy chủ', async () => {
    apiGet.mockResolvedValueOnce({ data: statusWith({ peers: 0 }) });
    render(<AdminReplicaPage />);
    expect(await screen.findByText('Chưa nối với node nào khác')).toBeTruthy();
    expect(screen.getByText('Chưa có gói nào.')).toBeTruthy();
  });

  test('node IPFS tắt: báo lỗi, trang vẫn hiện', async () => {
    apiGet.mockResolvedValueOnce({ data: statusWith({ available: false }) });
    render(<AdminReplicaPage />);
    expect(await screen.findByText('Node IPFS của server không chạy')).toBeTruthy();
    expect(screen.getByText('Node IPFS không chạy')).toBeTruthy();
  });

  test('dừng vì rẽ nhánh và có file mất: hiện cả hai', async () => {
    apiGet.mockResolvedValue({ data: statusWith({ bundles: [bundleRow(1)] }) });
    render(<AdminReplicaPage />);
    await screen.findByText('#1 – #10');

    apiPost.mockResolvedValueOnce({
      data: {
        published: true,
        message: 'Đã đưa 1 gói lên IPFS (số 2 tới 2).',
        stoppedBy: { reason: 'REPLICA_FORK', message: 'Nhật ký đã gửi bị viết lại.' },
        fileProblems: [{ attachmentId: 'aaaaaaaa-0000-4000-8000-000000000001', status: 'MISSING' }],
      },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Đóng gói ngay' }));
    expect(await screen.findByText('Dừng đóng gói: REPLICA_FORK')).toBeTruthy();
    expect(screen.getByText('1 file không có bản sao')).toBeTruthy();
    expect(screen.getByText(/mất trên đĩa/)).toBeTruthy();
  });

  test('server từ chối (IPFS tắt khi đóng gói): báo lỗi của server', async () => {
    apiGet.mockResolvedValue({ data: statusWith() });
    render(<AdminReplicaPage />);
    await screen.findByText('Chưa có gói nào.');
    apiPost.mockRejectedValueOnce({ response: { data: { error: { message: 'IPFS không chạy.' } } } });
    fireEvent.click(screen.getByRole('button', { name: 'Đóng gói ngay' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('IPFS không chạy.'));
  });
});
