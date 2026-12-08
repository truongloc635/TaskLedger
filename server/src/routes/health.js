import { Router } from 'express';
import { ping } from '../db/pool.js';
import { chainStatus } from '../chain/provider.js';
import { config } from '../config.js';

export const health = Router();

// M01-R03: trả { ok, db, chain } dạng boolean; chainInfo giữ chi tiết cho trang kiểm tra cài đặt.
// chain = true khi node Hardhat trả lời VÀ contract đã deploy tại địa chỉ trong shared/contract.json.
health.get('/', async (_req, res) => {
  const [db, chainInfo] = await Promise.all([ping(), chainStatus()]);
  const chain = chainInfo.node && chainInfo.contract;
  res.json({
    ok: db && chain,
    db,
    chain,
    chainInfo,
    demoMode: config.demoMode,
    time: new Date().toISOString(),
  });
});
