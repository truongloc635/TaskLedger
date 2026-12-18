// Nối dây cho phần ledger (A GĐ3): lắp cài đặt ở infra/ vào use case ở application/.
// Muốn đổi cách gọi chain (chain khác, thư viện khác) hay cách hỏi phần nhiệm vụ (GĐ2 gọi HTTP) thì
// chỉ sửa file này.
import * as anchorRegistry from './infra/chain/anchorRegistry.js';
import { taskLog } from './infra/inprocess/taskLog.js';
import { makeLedgerService } from './application/ledgerService.js';

export const ledgerService = makeLedgerService({ taskLog, anchorRegistry });
