// @vitest-environment jsdom
// Test component M07 (sản phẩm bàn giao): form giao nhiệm vụ (SC07) và hộp nộp kết quả (SC09), R07.
// Render thật bằng React trong jsdom, thao tác như người dùng (gõ, chọn, bấm), kiểm lỗi hiện ra và dữ
// liệu form trả cho màn hình.
import { describe, test, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';
import { AssignTaskForm } from '../../src/pages/AssignTaskPage.jsx';
import { SubmitModal } from '../../src/components/SubmitModal.jsx';

afterEach(cleanup);

const STAFF = [
  { id: 'staff-mat', displayName: 'An Mật', clearance: 1, wallet: '0x' + '1'.repeat(40), publicKey: {} },
  {
    id: 'staff-toi-mat',
    displayName: 'Bình Tối Mật',
    clearance: 2,
    wallet: '0x' + '2'.repeat(40),
    publicKey: {},
  },
  {
    id: 'staff-tuyet-mat',
    displayName: 'Chi Tuyệt Mật',
    clearance: 3,
    wallet: '0x' + '3'.repeat(40),
    publicKey: {},
  },
];

function renderAssignForm(leaderClearance = 2) {
  const onSubmit = vi.fn();
  render(
    <AssignTaskForm
      leader={{ id: 'leader-1', clearance: leaderClearance }}
      allStaff={STAFF}
      isStaffLoading={false}
      onSubmit={onSubmit}
      onCancel={() => {}}
      isBusy={false}
    />,
  );
  return { onSubmit };
}

const typeInto = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const submitAssignForm = () => fireEvent.click(screen.getByRole('button', { name: 'Giao nhiệm vụ' }));

describe('AssignTaskForm (SC07)', () => {
  test('cấp mật chỉ cho chọn tới cấp của Lãnh đạo', () => {
    renderAssignForm(2);
    const options = within(screen.getByLabelText(/Cấp mật/)).getAllByRole('option');
    expect(options.map(option => option.textContent)).toEqual(['Mật', 'Tối mật']);
  });

  test('chỉ hiện Nhân viên đủ cấp mật của nhiệm vụ đang chọn', () => {
    renderAssignForm(3);
    expect(screen.getByLabelText('An Mật')).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Cấp mật/), { target: { value: '2' } });
    expect(screen.queryByLabelText('An Mật')).toBeNull();
    expect(screen.getByLabelText('Bình Tối Mật')).toBeTruthy();
    expect(screen.getByLabelText('Chi Tuyệt Mật')).toBeTruthy();
  });

  test('form trống: hiện lỗi từng trường, KHÔNG gửi', () => {
    const { onSubmit } = renderAssignForm();
    submitAssignForm();
    expect(screen.getByText('Tiêu đề cần 5 đến 150 ký tự.')).toBeTruthy();
    expect(screen.getByText('Mô tả cần 10 đến 5000 ký tự.')).toBeTruthy();
    expect(screen.getByText('Chọn từ 1 đến 10 nhân viên.')).toBeTruthy();
    expect(screen.getByText('Chọn người nộp trong số thành viên.')).toBeTruthy();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByLabelText(/Tiêu đề/).getAttribute('aria-invalid')).toBe('true');
  });

  test('hạn chót chưa đủ 1 giờ thì báo lỗi', () => {
    const { onSubmit } = renderAssignForm();
    const in30Minutes = new Date(Date.now() + 30 * 60 * 1000);
    const pad = number => String(number).padStart(2, '0');
    typeInto(
      /Hạn chót/,
      `${in30Minutes.getFullYear()}-${pad(in30Minutes.getMonth() + 1)}-${pad(in30Minutes.getDate())}T${pad(in30Minutes.getHours())}:${pad(in30Minutes.getMinutes())}`,
    );
    submitAssignForm();
    expect(screen.getByText('Hạn chót phải sau thời điểm hiện tại ít nhất 1 giờ.')).toBeTruthy();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  test('chọn một thành viên thì người đó tự thành người nộp; form đúng thì gửi dữ liệu đã chuẩn hóa', () => {
    const { onSubmit } = renderAssignForm();
    typeInto(/Tiêu đề/, '   Rà soát hợp đồng   ');
    typeInto(/Mô tả/, 'Kiểm tra toàn bộ điều khoản thanh toán.');
    fireEvent.click(screen.getByLabelText('Bình Tối Mật'));
    expect(screen.getByLabelText(/Người nộp/).value).toBe('staff-toi-mat');

    submitAssignForm();

    expect(onSubmit).toHaveBeenCalledTimes(1);
    const submitted = onSubmit.mock.calls[0][0];
    expect(submitted.title).toBe('Rà soát hợp đồng'); // đã bỏ khoảng trắng hai đầu
    expect(submitted.classification).toBe(1);
    expect(submitted.members.map(member => member.id)).toEqual(['staff-toi-mat']);
    expect(submitted.submitterId).toBe('staff-toi-mat');
    expect(submitted.deadlineSeconds).toBeGreaterThan(Date.now() / 1000 + 3600);
  });

  test('bỏ chọn người đang là người nộp (còn 2 thành viên) thì phải chọn lại người nộp', () => {
    const { onSubmit } = renderAssignForm(3);
    typeInto(/Tiêu đề/, 'Rà soát hợp đồng');
    typeInto(/Mô tả/, 'Kiểm tra toàn bộ điều khoản thanh toán.');
    fireEvent.click(screen.getByLabelText('An Mật')); // một người: tự thành người nộp
    fireEvent.click(screen.getByLabelText('Bình Tối Mật'));
    fireEvent.click(screen.getByLabelText('Chi Tuyệt Mật'));
    expect(screen.getByLabelText(/Người nộp/).value).toBe('staff-mat');

    fireEvent.click(screen.getByLabelText('An Mật')); // bỏ chọn người nộp
    expect(screen.getByLabelText(/Người nộp/).value).toBe('');
    submitAssignForm();
    expect(screen.getByText('Chọn người nộp trong số thành viên.')).toBeTruthy();
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(/Người nộp/), { target: { value: 'staff-tuyet-mat' } });
    submitAssignForm();
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0][0].submitterId).toBe('staff-tuyet-mat');
  });
});

describe('SubmitModal (SC09)', () => {
  function renderSubmitModal() {
    const onConfirm = vi.fn();
    render(
      <SubmitModal
        leaderName="Lãnh đạo Hà"
        leaderKeyFingerprint="AB12 CD34"
        onClose={() => {}}
        onConfirm={onConfirm}
      />,
    );
    return { onConfirm };
  }
  const confirmSubmit = () => fireEvent.click(screen.getByRole('button', { name: 'Nộp và ký giao dịch' }));

  test('hiện tên và dấu vân tay khóa của Lãnh đạo để đối chiếu', () => {
    renderSubmitModal();
    expect(screen.getByText(/khóa công khai của Lãnh đạo Hà/)).toBeTruthy();
    expect(screen.getByText('AB12 CD34')).toBeTruthy();
  });

  test('nội dung dưới 10 ký tự: báo lỗi, không nộp', () => {
    const { onConfirm } = renderSubmitModal();
    typeInto(/Nội dung báo cáo/, 'Xong rồi');
    confirmSubmit();
    expect(screen.getByText('Nội dung cần 10 đến 10000 ký tự.')).toBeTruthy();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  test('ghi chú quá 300 ký tự: báo lỗi', () => {
    const { onConfirm } = renderSubmitModal();
    typeInto(/Nội dung báo cáo/, 'Đã hoàn thành rà soát toàn bộ.');
    typeInto(/Ghi chú/, 'x'.repeat(301));
    confirmSubmit();
    expect(screen.getByText('Ghi chú tối đa 300 ký tự.')).toBeTruthy();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  test('hợp lệ: trả nội dung và ghi chú đã bỏ khoảng trắng hai đầu', () => {
    const { onConfirm } = renderSubmitModal();
    typeInto(/Nội dung báo cáo/, '  Đã hoàn thành rà soát toàn bộ.  ');
    typeInto(/Ghi chú/, ' Xem phụ lục ');
    confirmSubmit();
    expect(onConfirm).toHaveBeenCalledWith({
      content: 'Đã hoàn thành rà soát toàn bộ.',
      note: 'Xem phụ lục',
      files: [],
    });
  });
});
