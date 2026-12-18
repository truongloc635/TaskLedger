# contracts

Contract `AnchorRegistry` (GĐ3 microservice): sổ ghi mốc neo của chuỗi nhật ký, chỉ cho thêm. Server gọi nó qua `server/src/ledger/infra/chain/anchorRegistry.js`. Giải thích đầy đủ ở `server/src/ledger/README.md`.

| File                        | Nội dung                                                                                                                                                       |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/AnchorRegistry.sol`    | Contract: `anchor(lastEventId, eventCount, entryHash)` chỉ ví đã triển khai gọi được, `lastEventId` phải tăng dần; `anchorCount`, `anchorAt`; event `Anchored` |
| `scripts/build.mjs`         | Biên dịch bằng `solc` bản npm (không cần cài Foundry hay Hardhat)                                                                                              |
| `build/AnchorRegistry.json` | ABI + bytecode, **có commit**: server chạy không cần solc                                                                                                      |

Biên dịch lại sau khi sửa contract: `npm run contracts:build`.
