import { Router } from 'express';
import { ping } from '../platform/pool.js';
import { config } from '../platform/config.js';

export const health = Router();

// M01-R03: trả { ok, db } dạng boolean cho trang kiểm tra cài đặt.
// Bản tập trung chỉ cần MySQL: không còn node blockchain hay contract để kiểm.
health.get('/', async (_req, res) => {
  const db = await ping();
  res.json({
    ok: db,
    db,
    demoMode: config.demoMode,
    time: new Date().toISOString(),
  });
});
