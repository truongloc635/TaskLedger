// Test M07 GĐ1: lớp gọi API (R02). Dùng adapter giả thay cho server: test kiểm đúng hành vi của
// interceptor (CSRF, refresh đúng một lần, SETUP_REQUIRED) mà không cần chạy server.
import { describe, test, expect, vi } from 'vitest';
import { createApiClient, readCookie, apiErrorMessage } from '../../src/api/client.js';

/** Trả về response giả đúng dạng axios mong đợi. */
const fakeResponse = (requestConfig, status, data = {}) => ({
  data,
  status,
  statusText: String(status),
  headers: {},
  config: requestConfig,
});

/** Lỗi HTTP giả đúng dạng axios ném ra (validateStatus mặc định: >= 400 là lỗi). */
function fakeHttpError(requestConfig, status, data) {
  const error = new Error('HTTP ' + status);
  error.config = requestConfig;
  error.response = fakeResponse(requestConfig, status, data);
  error.isAxiosError = true;
  return error;
}

describe('readCookie', () => {
  test('lấy đúng cookie theo tên, kể cả giá trị có dấu =', () => {
    expect(readCookie('a=1; csrf=abc==; b=2', 'csrf')).toBe('abc==');
    expect(readCookie('a=1', 'csrf')).toBeNull();
  });
});

describe('createApiClient (R02)', () => {
  test('request ghi có X-CSRF-Token lấy từ cookie; request đọc thì không', async () => {
    const seenHeaders = [];
    const adapter = async requestConfig => {
      seenHeaders.push([requestConfig.method, requestConfig.headers.get('X-CSRF-Token')]);
      return fakeResponse(requestConfig, 200);
    };
    const { client } = createApiClient({ adapter, getCookieText: () => 'csrf=token-cua-tab' });

    await client.post('/tasks', {});
    await client.get('/tasks');
    expect(seenHeaders).toEqual([
      ['post', 'token-cua-tab'],
      ['get', undefined],
    ]);
  });

  test('3 request cùng 401: chỉ refresh MỘT lần, rồi gọi lại cả 3', async () => {
    let refreshCount = 0;
    let sessionIsFresh = false;
    const adapter = async requestConfig => {
      if (requestConfig.url === '/auth/refresh') {
        refreshCount += 1;
        await new Promise(resolve => setTimeout(resolve, 10)); // refresh mất chút thời gian
        sessionIsFresh = true;
        return fakeResponse(requestConfig, 200);
      }
      if (!sessionIsFresh) throw fakeHttpError(requestConfig, 401, { error: { code: 'SESSION_EXPIRED' } });
      return fakeResponse(requestConfig, 200, { url: requestConfig.url });
    };
    const { client } = createApiClient({ adapter, getCookieText: () => '' });

    const responses = await Promise.all([client.get('/a'), client.get('/b'), client.get('/c')]);
    expect(refreshCount).toBe(1);
    expect(responses.map(response => response.data.url)).toEqual(['/a', '/b', '/c']);
  });

  test('refresh cũng 401: báo hết phiên, không lặp vô hạn', async () => {
    const calledUrls = [];
    const adapter = async requestConfig => {
      calledUrls.push(requestConfig.url);
      throw fakeHttpError(requestConfig, 401, { error: { code: 'SESSION_EXPIRED' } });
    };
    const { client, handlers } = createApiClient({ adapter, getCookieText: () => '' });
    handlers.onSessionExpired = vi.fn();

    await expect(client.get('/tasks')).rejects.toThrow();
    expect(handlers.onSessionExpired).toHaveBeenCalledOnce();
    expect(calledUrls).toEqual(['/tasks', '/auth/refresh']);
  });

  test('sai mật khẩu ở /auth/login (401) không đem đi refresh', async () => {
    const calledUrls = [];
    const adapter = async requestConfig => {
      calledUrls.push(requestConfig.url);
      throw fakeHttpError(requestConfig, 401, {
        error: { code: 'BAD_CREDENTIALS', message: 'Sai thông tin đăng nhập.' },
      });
    };
    const { client } = createApiClient({ adapter, getCookieText: () => '' });

    const loginError = await client.post('/auth/login', {}).catch(error => error);
    expect(calledUrls).toEqual(['/auth/login']);
    expect(apiErrorMessage(loginError)).toBe('Sai thông tin đăng nhập.');
  });

  test('403 SETUP_REQUIRED gọi onSetupRequired để chuyển tới SC03', async () => {
    const adapter = async requestConfig => {
      throw fakeHttpError(requestConfig, 403, { error: { code: 'SETUP_REQUIRED' } });
    };
    const { client, handlers } = createApiClient({ adapter, getCookieText: () => '' });
    handlers.onSetupRequired = vi.fn();

    await expect(client.get('/tasks')).rejects.toThrow();
    expect(handlers.onSetupRequired).toHaveBeenCalledOnce();
  });
});

describe('Hai tab, một trình duyệt: cookie bị tài khoản khác ghi đè', () => {
  test('gửi X-TaskLedger-User là người tab đang hiển thị, trừ /auth/me (câu hỏi "cookie là của ai")', async () => {
    const seenHeaders = [];
    const adapter = async requestConfig => {
      seenHeaders.push([requestConfig.url, requestConfig.headers.get('X-TaskLedger-User')]);
      return fakeResponse(requestConfig, 200);
    };
    const { client, handlers } = createApiClient({ adapter, getCookieText: () => '' });

    await client.get('/tasks'); // chưa đăng nhập: không có ai để gửi
    handlers.getExpectedUserId = () => 'id-lanh-dao';
    await client.get('/tasks');
    await client.get('/auth/me');
    expect(seenHeaders).toEqual([
      ['/tasks', undefined],
      ['/tasks', 'id-lanh-dao'],
      ['/auth/me', undefined],
    ]);
  });

  test('409 SESSION_USER_CHANGED gọi onUserChanged, không refresh, không coi là hết phiên', async () => {
    const calledUrls = [];
    const adapter = async requestConfig => {
      calledUrls.push(requestConfig.url);
      throw fakeHttpError(requestConfig, 409, { error: { code: 'SESSION_USER_CHANGED', message: 'đổi tài khoản' } });
    };
    const { client, handlers } = createApiClient({ adapter, getCookieText: () => '' });
    handlers.onUserChanged = vi.fn();
    handlers.onSessionExpired = vi.fn();

    await expect(client.post('/tasks', {})).rejects.toThrow();
    expect(handlers.onUserChanged).toHaveBeenCalledTimes(1);
    expect(handlers.onSessionExpired).not.toHaveBeenCalled();
    expect(calledUrls).toEqual(['/tasks']);
  });
});
