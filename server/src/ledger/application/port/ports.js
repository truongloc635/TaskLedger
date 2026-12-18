// PORT của phần ledger (A GĐ3 microservice): những thứ lớp application CẦN nhưng không tự làm. Chỉ là
// mô tả bằng JSDoc (JavaScript không có interface), để người đọc và infra cài đúng.
//
// Ai cài port nào (nối dây ở ledger/wiring.js):
//   TaskLog         -> infra/inprocess/taskLog.js (gọi sang phần nhiệm vụ qua task/index.js)
//   AnchorRegistry  -> infra/chain/anchorRegistry.js (ethers, gọi contract trên chain Anvil)
//
// Phần ledger KHÔNG có bảng MySQL nào: sổ của nó chính là contract trên chain. Nhờ vậy người nắm
// database không sửa được mốc đã neo, đó là lý do tồn tại của phần này.

/**
 * Nhật ký nhiệm vụ, nhìn từ phía ledger: chỉ có số dòng và hash, không có nội dung nhiệm vụ.
 * @typedef {object} TaskLog
 * @property {() => Promise<{lastEventId: number, lastEntryHash: string, eventCount: number}>} readChainHead
 * @property {(eventId: number) => Promise<string|null>} findEntryHash  null nếu dòng không còn
 * @property {() => Promise<{ok: boolean, checkedCount: number, headHash?: string, brokenAt?: object}>} verifyLog
 */

/**
 * Một mốc đã neo trên chain.
 * @typedef {object} ChainAnchor
 * @property {number} index        số thứ tự trong contract, đếm từ 0
 * @property {number} lastEventId
 * @property {number} eventCount
 * @property {string} entryHash    0x + 64 hex
 * @property {string} [txHash]
 * @property {number} [blockNumber]
 */

/**
 * Contract AnchorRegistry. Mọi hàm ném appError(UNAVAILABLE, 'LEDGER_UNAVAILABLE') khi không gọi được chain.
 * @typedef {object} AnchorRegistry
 * @property {() => Promise<object>} getStatus  chainId, địa chỉ contract, ví, số mốc, block hiện tại
 * @property {() => Promise<ChainAnchor|null>} readLatestAnchor
 * @property {() => Promise<ChainAnchor[]>} readAnchors  mọi mốc, cũ trước mới sau
 * @property {(blockNumbers: number[]) => Promise<Map<number, string>>} readBlockTimes  ISO theo block
 * @property {(anchor: {lastEventId: number, eventCount: number, entryHash: string}) => Promise<ChainAnchor>} submitAnchor
 */

export {};
