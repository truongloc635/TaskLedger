import { Router } from 'express';
import { ping } from '../db/pool.js';
import { chainStatus } from '../chain/provider.js';
import { config } from '../config.js';

export const health = Router();

health.get('/', async (_req, res) => {
  const [db, chain] = await Promise.all([ping(), chainStatus()]);
  res.json({ ok: db && chain.node && chain.contract, db, chain, demoMode: config.demoMode, time: new Date().toISOString() });
});
