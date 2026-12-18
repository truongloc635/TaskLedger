// identity-service khi chạy TÁCH (GĐ2 microservice): tài khoản, đăng nhập, phiên, quản trị tài khoản,
// và API nội bộ cho task-, ledger-service. Chạy bằng main.js; test dựng app này trên cổng tạm.
import { makeServiceApp } from '../platform/serviceApp.js';
import { ping } from '../platform/pool.js';
import { authRouter, meRouter, usersRouter, adminUsersRouter } from './index.js';
import { internalRouter } from './present/http/internalRoutes.js';

export function buildIdentityServiceApp() {
  return makeServiceApp({
    name: 'identity',
    checkHealth: async () => {
      const db = await ping();
      return { ok: db, db };
    },
    mountRoutes(app) {
      app.use('/api/v1/auth', authRouter);
      app.use('/api/v1/me', meRouter);
      app.use('/api/v1/users', usersRouter);
      app.use('/api/v1/admin', adminUsersRouter);
      app.use('/internal', internalRouter);
    },
  });
}
