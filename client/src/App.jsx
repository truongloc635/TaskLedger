// Gốc ứng dụng (M07): bộ định tuyến và chốt chặn điều hướng (M07-R03).
//
// Đường dẫn tiếng Việt không dấu, mỗi màn hình SC01–SC16 một đường dẫn:
//   /dang-nhap (SC01, SC02)   /thiet-lap (SC03)   /mo-khoa (SC04)   /ho-so (SC05)
//   /tong-quan (SC06B, giao diện 2.0)   /nhiem-vu (SC06)   /nhiem-vu/moi (SC07)   /nhiem-vu/:taskId (SC08–SC11)   /kho-luu-tru (SC12)
//   /quan-tri/tai-khoan (SC13)   /quan-tri/nhat-ky (SC14)   /quan-tri/an-ninh (SC15, SC16)
//   /quan-tri/toan-ven (SC17)   /quan-tri/ban-sao (bản sao phi tập trung, A GĐ4 bản sao)
//   /kiem-tra: trang kiểm tra cài đặt của M01
import { useEffect } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { apiHandlers } from './api/client.js';
import { SessionProvider, useSession, requiredGatePath, homePathFor } from './session.jsx';
import { ServerStatusProvider } from './serverStatus.jsx';
import { ToastProvider, useToast } from './components/Toast.jsx';
import { Layout } from './components/Layout.jsx';
import { InstallCheck } from './pages/InstallCheck.jsx';
import { LoginPage } from './pages/LoginPage.jsx';
import { SetupPage } from './pages/SetupPage.jsx';
import { UnlockPage } from './pages/UnlockPage.jsx';
import { ProfilePage } from './pages/ProfilePage.jsx';
import { WsProvider } from './ws/WsProvider.jsx';
import { TaskListPage } from './pages/TaskListPage.jsx';
import { OverviewPage } from './pages/OverviewPage.jsx';
import { AssignTaskPage } from './pages/AssignTaskPage.jsx';
import { TaskDetailPage } from './pages/TaskDetailPage.jsx';
import { ArchivePage } from './pages/ArchivePage.jsx';
import { AdminUsersPage } from './pages/AdminUsersPage.jsx';
import { AdminLogsPage } from './pages/AdminLogsPage.jsx';
import { SecurityPage } from './pages/SecurityPage.jsx';
import { AdminIntegrityPage } from './pages/AdminIntegrityPage.jsx';
import { AdminReplicaPage } from './pages/AdminReplicaPage.jsx';

function LoadingScreen() {
  return (
    <div className="flex min-h-screen items-center justify-center" role="status">
      <p className="font-body text-body-md text-on-surface-secondary">Đang tải…</p>
    </div>
  );
}

/**
 * Bọc các màn hình trong ứng dụng: chưa đăng nhập, chưa thiết lập xong, chưa mở khóa thì chuyển đi
 * đúng chỗ (M07-R03). `roles`: chỉ vai trò này mới được vào (ví dụ quản trị chỉ ADMIN).
 * Đây chỉ là điều hướng cho tiện: quyền thật do server kiểm ở MỌI API, giao diện không phải lớp bảo vệ.
 */
function RequireReady({ roles, children }) {
  const session = useSession();
  if (session.status === 'loading') return <LoadingScreen />;
  const gatePath = requiredGatePath(session);
  if (gatePath) return <Navigate to={gatePath} replace />;
  if (roles && !roles.includes(session.user.role)) return <Navigate to={homePathFor(session.user)} replace />;
  return children;
}

/** Nối lớp API với router: 403 SETUP_REQUIRED thì chuyển tới SC03 (M07-R02). */
function ApiNavigationBridge() {
  const navigate = useNavigate();
  const location = useLocation();
  useEffect(() => {
    apiHandlers.onSetupRequired = () => {
      if (location.pathname !== '/thiet-lap') navigate('/thiet-lap', { replace: true });
    };
  }, [navigate, location.pathname]);
  return null;
}

/**
 * Tab vừa bị chuyển sang tài khoản khác (tab khác đăng nhập người khác): báo cho người dùng biết vì
 * sao màn hình đổi. Lớp phiên nằm ngoài ToastProvider nên không tự gọi toast được, phải qua đây.
 */
function AccountChangeNotice() {
  const { accountNotice, clearAccountNotice } = useSession();
  const showToast = useToast();
  useEffect(() => {
    if (!accountNotice) return;
    showToast(accountNotice, 'bad');
    clearAccountNotice();
  }, [accountNotice, clearAccountNotice, showToast]);
  return null;
}

function AppRoutes() {
  const session = useSession();
  return (
    <>
      <ApiNavigationBridge />
      <AccountChangeNotice />
      <Routes>
        <Route path="/kiem-tra" element={<InstallCheck />} />
        <Route path="/dang-nhap" element={<LoginPage />} />
        <Route path="/thiet-lap" element={<SetupPage />} />
        <Route path="/mo-khoa" element={<UnlockPage />} />

        <Route
          element={
            <RequireReady>
              <Layout />
            </RequireReady>
          }
        >
          <Route path="/ho-so" element={<ProfilePage />} />
          <Route
            path="/tong-quan"
            element={
              <RequireReady roles={['LEADER', 'STAFF']}>
                <OverviewPage />
              </RequireReady>
            }
          />
          <Route
            path="/nhiem-vu"
            element={
              <RequireReady roles={['LEADER', 'STAFF']}>
                <TaskListPage />
              </RequireReady>
            }
          />
          <Route
            path="/nhiem-vu/moi"
            element={
              <RequireReady roles={['LEADER']}>
                <AssignTaskPage />
              </RequireReady>
            }
          />
          <Route
            path="/nhiem-vu/:taskId"
            element={
              <RequireReady roles={['LEADER', 'STAFF']}>
                <TaskDetailPage />
              </RequireReady>
            }
          />
          <Route
            path="/kho-luu-tru"
            element={
              <RequireReady roles={['LEADER']}>
                <ArchivePage />
              </RequireReady>
            }
          />
          <Route
            path="/quan-tri/tai-khoan"
            element={
              <RequireReady roles={['ADMIN']}>
                <AdminUsersPage />
              </RequireReady>
            }
          />
          <Route
            path="/quan-tri/nhat-ky"
            element={
              <RequireReady roles={['ADMIN']}>
                <AdminLogsPage />
              </RequireReady>
            }
          />
          <Route
            path="/quan-tri/toan-ven"
            element={
              <RequireReady roles={['ADMIN']}>
                <AdminIntegrityPage />
              </RequireReady>
            }
          />
          <Route
            path="/quan-tri/ban-sao"
            element={
              <RequireReady roles={['ADMIN']}>
                <AdminReplicaPage />
              </RequireReady>
            }
          />
          <Route
            path="/quan-tri/an-ninh"
            element={
              <RequireReady roles={['ADMIN']}>
                <SecurityPage />
              </RequireReady>
            }
          />
        </Route>

        <Route
          path="*"
          element={
            session.status === 'loading' ? (
              <LoadingScreen />
            ) : (
              <Navigate to={requiredGatePath(session) ?? homePathFor(session.user)} replace />
            )
          }
        />
      </Routes>
    </>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <ServerStatusProvider>
        <SessionProvider>
          <WsProvider>
            <ToastProvider>
              <AppRoutes />
            </ToastProvider>
          </WsProvider>
        </SessionProvider>
      </ServerStatusProvider>
    </BrowserRouter>
  );
}
