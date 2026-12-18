// npm run build -w contracts: biên dịch contracts/src/AnchorRegistry.sol thành build/AnchorRegistry.json
// (ABI + bytecode) để server triển khai và gọi.
//
// Vì sao dùng solc bản npm (solc-js) thay vì Foundry hay Hardhat: chỉ có một contract nhỏ, solc-js là
// JavaScript thuần nên `npm install` là đủ, không phải cài thêm công cụ nào vào máy. File build được
// commit vào repo: server chạy không cần solc, ai đọc code cũng thấy đúng bytecode đang dùng.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import solc from 'solc';

const CONTRACTS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONTRACT_NAME = 'AnchorRegistry';
const sourceFile = `${CONTRACT_NAME}.sol`;

const input = {
  language: 'Solidity',
  sources: { [sourceFile]: { content: readFileSync(path.join(CONTRACTS_DIR, 'src', sourceFile), 'utf8') } },
  settings: {
    optimizer: { enabled: true, runs: 200 },
    // "paris": không dùng opcode PUSH0 / MCOPY của các bản EVM mới, chain nào cũng chạy được.
    evmVersion: 'paris',
    outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object'] } },
  },
};

const output = JSON.parse(solc.compile(JSON.stringify(input)));
const errors = (output.errors ?? []).filter(item => item.severity === 'error');
for (const item of output.errors ?? []) console.error(item.formattedMessage);
if (errors.length) process.exit(1);

const compiled = output.contracts[sourceFile][CONTRACT_NAME];
const artifact = {
  contractName: CONTRACT_NAME,
  compiler: `solc ${solc.version()}`,
  abi: compiled.abi,
  bytecode: '0x' + compiled.evm.bytecode.object,
};
mkdirSync(path.join(CONTRACTS_DIR, 'build'), { recursive: true });
const outputFile = path.join(CONTRACTS_DIR, 'build', `${CONTRACT_NAME}.json`);
writeFileSync(outputFile, JSON.stringify(artifact, null, 2) + '\n');
console.log(
  `Đã biên dịch ${CONTRACT_NAME} (${artifact.compiler}) → ${path.relative(process.cwd(), outputFile)}`,
);
