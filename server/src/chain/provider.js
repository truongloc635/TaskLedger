// Kết nối node Hardhat và contract TaskLedger (gói M04 mở rộng: registrar, verifier, listener).
import { JsonRpcProvider, Contract } from 'ethers';
import { config } from '../config.js';

export const provider = new JsonRpcProvider(config.chain.rpcUrl, undefined, { staticNetwork: true });
export const contract =
  config.chain.address && config.chain.abi
    ? new Contract(config.chain.address, config.chain.abi, provider)
    : null;

export async function chainStatus() {
  try {
    const block = await provider.getBlockNumber();
    const code = config.chain.address ? await provider.getCode(config.chain.address) : '0x';
    return { node: true, block, contract: code !== '0x', address: config.chain.address };
  } catch {
    return { node: false, block: null, contract: false, address: config.chain.address };
  }
}
