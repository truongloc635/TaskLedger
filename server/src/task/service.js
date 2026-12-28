// task-service khi chạy TÁCH (GĐ2 microservice): nhiệm vụ, bài nộp, file đính kèm, nhật ký, chat
// WebSocket, job báo quá hạn, và API nội bộ cho identity-, ledger-service.
import { makeServiceApp } from '../platform/serviceApp.js';
import { ping } from './infra/mysql/db.js';
import {
  tasksRouter,
  archiveRouter,
  attachmentsRouter,
  wsTicketRouter,
  serverKeyRouter,
  auditAdminRouter,
  replicaAdminRouter,
  replicaFollowerRouter,
} from './index.js';
import { internalRouter } from './present/http/internalRoutes.js';

export function buildTaskServiceApp() {
  return makeServiceApp({
    name: 'task',
    checkHealth: async () => {
      const db = await ping();
      return { ok: db, db };
    },
    mountRoutes(app) {
      app.use('/api/v1/tasks', tasksRouter);
      app.use('/api/v1/archive', archiveRouter);
      app.use('/api/v1/attachments', attachmentsRouter);
      app.use('/api/v1/ws-ticket', wsTicketRouter);
      app.use('/api/v1/server-key', serverKeyRouter);
      app.use('/api/v1/admin', auditAdminRouter);
      app.use('/api/v1/admin', replicaAdminRouter);
      app.use('/api/v1/replica', replicaFollowerRouter);
      app.use('/internal', internalRouter);
    },
  });
}
