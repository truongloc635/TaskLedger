// Deploy TaskLedger lên node local, ghi địa chỉ và ABI vào shared/contract.json, rồi đăng ký ví mẫu.
// Server (M04) và trình duyệt (M07) đọc chung file này, nên chỉ có một nguồn địa chỉ và ABI:
// deploy lại là cả hai tự dùng contract mới, không ai phải chép tay địa chỉ (M03-R08).
// File này không commit (.gitignore) vì địa chỉ đổi mỗi lần chạy node mới.
const fs = require('node:fs');
const path = require('node:path');
const hre = require('hardhat');
const { seedChain } = require('./seed-chain');

async function main() {
  const [registrar] = await hre.ethers.getSigners();
  const ledgerFactory = await hre.ethers.getContractFactory('TaskLedger');
  const ledger = await ledgerFactory.deploy();
  await ledger.waitForDeployment();
  const address = await ledger.getAddress();
  const receipt = await ledger.deploymentTransaction().wait();
  const { abi } = await hre.artifacts.readArtifact('TaskLedger');

  // deployBlock: server bắt đầu quét sự kiện từ block này, không phải quét từ block 0.
  const contractJsonPath = path.resolve(__dirname, '../../shared/contract.json');
  fs.writeFileSync(
    contractJsonPath,
    JSON.stringify(
      { address, chainId: 31337, registrar: registrar.address, deployBlock: receipt.blockNumber, abi },
      null,
      2,
    ),
  );
  console.log(`TaskLedger: ${address} (block ${receipt.blockNumber})`);
  console.log(`Đã ghi ${path.relative(process.cwd(), contractJsonPath)}`);

  if (process.env.SEED_CHAIN !== 'false') {
    console.log('Đăng ký ví mẫu:');
    await seedChain(ledger, hre.ethers);
  }
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
