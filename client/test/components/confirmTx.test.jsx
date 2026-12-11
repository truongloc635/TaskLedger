// @vitest-environment jsdom
// Test component M07 GĐ13: hộp thoại ký giao dịch thay cửa sổ MetaMask. Người dùng phải thấy hàm,
// tham số và tự bấm Ký hoặc Từ chối; đang chờ thì không đóng được bằng Esc (tránh bỏ dở giữa chừng).
import { describe, test, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { ConfirmTxModal, TX_STEPS } from '../../src/components/ConfirmTxModal.jsx';

afterEach(cleanup);

const CONTRACT_CALL = { functionName: 'accept', params: [['taskId', 7]] };

function renderModal(overrides = {}) {
  const handlers = { onApprove: vi.fn(), onReject: vi.fn(), onClose: vi.fn() };
  render(
    <ConfirmTxModal
      title="Nhận nhiệm vụ"
      currentStep="sign"
      contractCall={CONTRACT_CALL}
      isAwaitingApproval
      {...handlers}
      {...overrides}
    />,
  );
  return handlers;
}

describe('ConfirmTxModal: ký trong app (GĐ13)', () => {
  test('bước ký không còn nhắc MetaMask', () => {
    expect(TX_STEPS.find(step => step.key === 'sign').label).not.toMatch(/MetaMask/);
  });

  test('đang chờ: hiện hàm, tham số, nút Ký và Từ chối; bấm Ký gọi onApprove', () => {
    const handlers = renderModal();
    expect(screen.getByText('accept')).toBeTruthy();
    expect(screen.getByText('taskId')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Ký giao dịch' }));
    expect(handlers.onApprove).toHaveBeenCalledTimes(1);
    expect(handlers.onReject).not.toHaveBeenCalled();
  });

  test('bấm Từ chối gọi onReject; Esc không đóng hộp thoại khi đang chờ', () => {
    const handlers = renderModal();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(handlers.onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Từ chối' }));
    expect(handlers.onReject).toHaveBeenCalledTimes(1);
  });

  test('đã ký, đang chờ block: không còn nút Ký (không ký lần hai được)', () => {
    renderModal({ currentStep: 'mine', isAwaitingApproval: false });
    expect(screen.queryByRole('button', { name: 'Ký giao dịch' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Chờ xác nhận block…' }).disabled).toBe(true);
  });
});
