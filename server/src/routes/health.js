import { Router } from 'express';
import { pingIdentityDatabase } from '../identity/index.js';
import { pingTaskDatabase } from '../task/index.js';
import { config } from '../platform/config.js';

export const health = Router();

// M01-R03: trả { ok, db } dạng boolean cho trang kiểm tra cài đặt.
// Bản tập trung chỉ cần MySQL. GĐ2c: hai schema (identity, task), cả hai phải kết nối được.
// (Bản chạy tách dùng /api/v1/health của gateway, gộp từ /internal/health của từng service.)
health.get('/', async (_req, res) => {
  const db = (await pingIdentityDatabase()) && (await pingTaskDatabase());
  res.json({
    ok: db,
    db,
    demoMode: config.demoMode,
    time: new Date().toISOString(),
  });
});
