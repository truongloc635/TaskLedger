// Đăng ký tài khoản Hardhat 1..5 lên contract. Chỉ dùng mạng local, khi cần thử contract trực tiếp.
// Từ M07 GĐ12 database mẫu KHÔNG gắn các ví này nữa (người dùng có ví riêng sinh trong trình duyệt);
// deploy chỉ gọi file này khi SEED_CHAIN=true.
// Tài khoản Hardhat: số 0 là registrar (server), 1 đến 5 là người dùng mẫu (M03-R08).
// Chỉ 5 tài khoản vì database mẫu chỉ có 5 người dùng có ví; Quản trị viên không có ví.
// Phải khớp đúng ví và cấp mật trong database: lệch nhau thì server cho phép giao việc mà
// contract lại revert (hoặc ngược lại), lúc demo rất khó hiểu.
const ROLE = { None: 0, Leader: 1, Staff: 2 };
const DEMO_USERS = [
  { index: 1, username: 'duc.tm', role: ROLE.Leader, clearance: 3 },
  { index: 2, username: 'ha.lt', role: ROLE.Leader, clearance: 2 },
  { index: 3, username: 'an.nv', role: ROLE.Staff, clearance: 3 },
  { index: 4, username: 'chi.pq', role: ROLE.Staff, clearance: 2 },
  { index: 5, username: 'long.dh', role: ROLE.Staff, clearance: 1 },
];

async function seedChain(ledger, ethers) {
  const signers = await ethers.getSigners();
  for (const demoUser of DEMO_USERS) {
    const walletAddress = await signers[demoUser.index].getAddress();
    // Chờ từng giao dịch được đào (.wait()) rồi mới gửi cái sau, để in ra là đã chắc chắn lên chain.
    await (await ledger.setMember(walletAddress, demoUser.role, demoUser.clearance)).wait();
    console.log(
      `  ${demoUser.username.padEnd(8)} ${walletAddress}  role=${demoUser.role} clearance=${demoUser.clearance}`,
    );
  }
}

module.exports = { seedChain, DEMO_USERS };

if (require.main === module) {
  (async () => {
    const hre = require('hardhat');
    const { address } = require('../../shared/contract.json');
    const ledger = await hre.ethers.getContractAt('TaskLedger', address);
    await seedChain(ledger, hre.ethers);
  })().catch(error => {
    console.error(error);
    process.exit(1);
  });
}
