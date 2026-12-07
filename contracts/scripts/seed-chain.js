// Đăng ký ví mẫu lên contract, khớp database/04_seed_demo.sql. Chỉ dùng mạng local.
// Tài khoản Hardhat: số 0 là registrar (server), 1 đến 5 là người dùng mẫu.
const ROLE = { None: 0, Leader: 1, Staff: 2 };
const DEMO = [
  { index: 1, username: 'duc.tm', role: ROLE.Leader, clearance: 3 },
  { index: 2, username: 'ha.lt', role: ROLE.Leader, clearance: 2 },
  { index: 3, username: 'an.nv', role: ROLE.Staff, clearance: 3 },
  { index: 4, username: 'chi.pq', role: ROLE.Staff, clearance: 2 },
  { index: 5, username: 'long.dh', role: ROLE.Staff, clearance: 1 },
];

async function seedChain(ledger, ethers) {
  const signers = await ethers.getSigners();
  for (const d of DEMO) {
    const addr = await signers[d.index].getAddress();
    await (await ledger.setMember(addr, d.role, d.clearance)).wait();
    console.log(`  ${d.username.padEnd(8)} ${addr}  role=${d.role} clearance=${d.clearance}`);
  }
}

module.exports = { seedChain, DEMO };

if (require.main === module) {
  (async () => {
    const hre = require('hardhat');
    const { address } = require('../../shared/contract.json');
    const ledger = await hre.ethers.getContractAt('TaskLedger', address);
    await seedChain(ledger, hre.ethers);
  })().catch(e => {
    console.error(e);
    process.exit(1);
  });
}
