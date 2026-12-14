// Lớp gọi REST API (M07-R02). Mọi màn hình gọi server qua `api` ở file này, không tự dùng fetch.
//
// Ba việc làm sẵn để màn hình khỏi lo:
//   1. CSRF: đọc cookie "csrf" (không HttpOnly) rồi gắn vào header X-CSRF-Token của mọi request ghi.
//      Trang của kẻ tấn công không đọc được cookie của origin này nên không giả được header (M02).
//   2. Hết phiên (401): gọi POST /auth/refresh ĐÚNG MỘT LẦN rồi gọi lại request ban đầu.
//      Mười request cùng nhận 401 thì cũng chỉ một lần refresh: refresh token bị xoay vòng hai lần
//      bị server coi là token bị đánh cắp và thu hồi MỌI phiên (M02, session.js).
//   3. 403 SETUP_REQUIRED: tài khoản chưa đổi mật khẩu tạm hoặc chưa bật 2FA thì chuyển tới SC03.
//   4. Header X-TaskLedger-User: id người dùng mà tab đang hiển thị. Cookie phiên dùng chung cho mọi
//      tab, nên tab khác đăng nhập tài khoản khác là cookie đổi chủ. Server so header với chủ cookie,
//      khác thì trả 409 SESSION_USER_CHANGED và lớp phiên chuyển tab sang đúng người (session.jsx).
import axios from 'axios';

export const API_BASE_URL = '/api/v1';
const CSRF_COOKIE_NAME = 'csrf';
const WRITE_METHODS = ['post', 'put', 'patch', 'delete'];

/** Các API tự lo phiên: 401 ở đây là sai mật khẩu hay sai mã, KHÔNG được đem đi refresh. */
const NO_REFRESH_PATHS = ['/auth/login', '/auth/2fa/verify', '/auth/refresh', '/auth/logout'];

export const EXPECTED_USER_HEADER = 'X-TaskLedger-User';
/**
 * /auth/me là câu hỏi "cookie này là của ai?": KHÔNG gửi header, nếu không thì tab đã bị đổi tài khoản
 * sẽ không bao giờ hỏi được người mới là ai (lần nào cũng nhận 409).
 */
const NO_EXPECTED_USER_PATHS = ['/auth/me'];

/** Đọc một cookie theo tên. document.cookie là chuỗi "a=1; csrf=abc; b=2". */
export function readCookie(cookieText, cookieName) {
  for (const cookiePart of cookieText.split(';')) {
    const [rawName, ...valueParts] = cookiePart.trim().split('=');
    if (rawName === cookieName) return decodeURIComponent(valueParts.join('='));
  }
  return null;
}

/**
 * Chạy hàm trong khóa dùng chung giữa các TAB (Web Locks API). Hai tab cùng hết phiên một lúc thì tab
 * sau chờ tab trước refresh xong, rồi refresh tiếp bằng cookie mới; không bao giờ hai tab cùng gửi
 * một refresh token. Trình duyệt quá cũ không có Web Locks thì chạy thẳng.
 */
function runWithCrossTabLock(lockName, task) {
  const locks = globalThis.navigator?.locks;
  return locks ? locks.request(lockName, task) : task();
}

/**
 * Tạo một axios client. Tách thành hàm để test truyền `adapter` giả (không cần server thật) và
 * `getCookieText` giả (Node không có document).
 * @param {{ adapter?: Function, getCookieText?: () => string }} [options]
 */
export function createApiClient({ adapter, getCookieText = () => globalThis.document?.cookie ?? '' } = {}) {
  const client = axios.create({ baseURL: API_BASE_URL, withCredentials: true, adapter, timeout: 30_000 });

  // Màn hình đăng ký các hàm này (App.jsx): API không tự biết router hay trạng thái đăng nhập.
  // getExpectedUserId: lớp phiên (session.jsx) trả id người tab đang hiển thị, hoặc null nếu chưa đăng nhập.
  const handlers = {
    onSessionExpired: () => {},
    onSetupRequired: () => {},
    onUserChanged: () => {},
    getExpectedUserId: () => null,
  };

  client.interceptors.request.use(requestConfig => {
    const expectedUserId = handlers.getExpectedUserId();
    if (expectedUserId && !NO_EXPECTED_USER_PATHS.includes(requestConfig.url)) {
      requestConfig.headers.set(EXPECTED_USER_HEADER, expectedUserId);
    }
    if (WRITE_METHODS.includes(requestConfig.method)) {
      const csrfToken = readCookie(getCookieText(), CSRF_COOKIE_NAME);
      if (csrfToken) requestConfig.headers.set('X-CSRF-Token', csrfToken);
    }
    return requestConfig;
  });

  // Một promise refresh dùng chung trong tab: ai tới sau thì chờ đúng promise đang chạy.
  let refreshInFlight = null;
  const refreshSessionOnce = () => {
    refreshInFlight ??= runWithCrossTabLock('taskledger-refresh', () => client.post('/auth/refresh')).finally(
      () => {
        refreshInFlight = null;
      },
    );
    return refreshInFlight;
  };

  client.interceptors.response.use(undefined, async error => {
    const failedRequest = error.config;
    const status = error.response?.status;
    const errorCode = error.response?.data?.error?.code;

    if (status === 403 && errorCode === 'SETUP_REQUIRED') handlers.onSetupRequired();
    if (status === 409 && errorCode === 'SESSION_USER_CHANGED') handlers.onUserChanged();

    const mayRefresh =
      status === 401 &&
      failedRequest &&
      !failedRequest.alreadyRetried &&
      !NO_REFRESH_PATHS.includes(failedRequest.url);
    if (!mayRefresh) throw error;

    // Đánh dấu để request gọi lại mà vẫn 401 thì không refresh thêm lần nữa (không lặp vô hạn).
    failedRequest.alreadyRetried = true;
    try {
      await refreshSessionOnce();
    } catch {
      handlers.onSessionExpired();
      throw error;
    }
    return client(failedRequest);
  });

  return { client, handlers };
}

const { client: api, handlers: apiHandlers } = createApiClient();
export { api, apiHandlers };

/**
 * Câu báo lỗi tiếng Việt cho người dùng. Server luôn trả { error: { code, message } } bằng tiếng Việt,
 * nên ưu tiên dùng message của server; không có thì dùng câu chung.
 */
export function apiErrorMessage(error, fallbackMessage = 'Có lỗi xảy ra, vui lòng thử lại.') {
  if (error?.response?.data?.error?.message) return error.response.data.error.message;
  if (error?.code === 'ERR_NETWORK') return 'Không kết nối được server. Kiểm tra server đã chạy chưa.';
  return fallbackMessage;
}

/** Mã lỗi của server (VALIDATION, WRONG_PASSWORD...), hoặc null. */
export const apiErrorCode = error => error?.response?.data?.error?.code ?? null;
