// Deploy TaskLedger lên node local, ghi địa chỉ và ABI vào shared/contract.json, rồi đăng ký ví mẫu.
const fs = require('node:fs');
const path = require('node:path');
const hre = require('hardhat');
const { seedChain } = require('./seed-chain');

async function main() {
  const [registrar] = await hre.ethers.getSigners();
  const Ledger = await hre.ethers.getContractFactory('TaskLedger');
  const ledger = await Ledger.deploy();
  await ledger.waitForDeployment();
  const address = await ledger.getAddress();
  const receipt = await ledger.deploymentTransaction().wait();
  const { abi } = await hre.artifacts.readArtifact('TaskLedger');

  const out = path.resolve(__dirname, '../../shared/contract.json');
  fs.writeFileSync(
    out,
    JSON.stringify(
      { address, chainId: 31337, registrar: registrar.address, deployBlock: receipt.blockNumber, abi },
      null,
      2,
    ),
  );
  console.log(`TaskLedger: ${address} (block ${receipt.blockNumber})`);
  console.log(`Đã ghi ${path.relative(process.cwd(), out)}`);

  if (process.env.SEED_CHAIN !== 'false') {
    console.log('Đăng ký ví mẫu:');
    await seedChain(ledger, hre.ethers);
  }
}

main().catch(e => {
  console.error(e);
  process.exit(1);
});
