// Test M07 GĐ1: chốt chặn điều hướng (R03). requiredGatePath là hàm thuần nên test không cần React.
import { describe, test, expect } from 'vitest';
import { requiredGatePath, homePathFor, isSetupComplete } from '../../src/session.jsx';

const doneSetup = { mustChangePassword: false, totpEnabled: true, done: true };
const staff = { role: 'STAFF', hasKeys: true };

describe('requiredGatePath (R03)', () => {
  test('chưa đăng nhập thì về SC01', () => {
    expect(requiredGatePath({ status: 'anonymous' })).toBe('/dang-nhap');
  });

  test('chưa đổi mật khẩu tạm hoặc chưa bật 2FA thì về SC03', () => {
    const notDone = { mustChangePassword: true, totpEnabled: false, done: false };
    expect(requiredGatePath({ status: 'authenticated', user: staff, setup: notDone })).toBe('/thiet-lap');
  });

  test('Lãnh đạo, Nhân viên chưa có cặp khóa thì vẫn ở SC03 (bước 3), dù server coi là xong', () => {
    const userWithoutKeys = { role: 'LEADER', hasKeys: false };
    expect(requiredGatePath({ status: 'authenticated', user: userWithoutKeys, setup: doneSetup })).toBe(
      '/thiet-lap',
    );
  });

  test('có khóa nhưng chưa mở trong tab này thì về SC04', () => {
    const session = { status: 'authenticated', user: staff, setup: doneSetup, isKeyUnlocked: false };
    expect(requiredGatePath(session)).toBe('/mo-khoa');
  });

  test('đủ hết thì được vào ứng dụng', () => {
    const session = { status: 'authenticated', user: staff, setup: doneSetup, isKeyUnlocked: true };
    expect(requiredGatePath(session)).toBeNull();
  });

  test('Quản trị viên không cần khóa mã hóa: không qua SC04', () => {
    const admin = { role: 'ADMIN', hasKeys: false };
    expect(isSetupComplete(admin, doneSetup)).toBe(true);
    expect(
      requiredGatePath({ status: 'authenticated', user: admin, setup: doneSetup, isKeyUnlocked: false }),
    ).toBeNull();
    expect(homePathFor(admin)).toBe('/quan-tri/tai-khoan');
    expect(homePathFor(staff)).toBe('/nhiem-vu');
  });
});
