// The browser ChainAdapter: reads and logs go through the RPC, writes through
// the user's wallet (EIP-1193). Spends by a MIST identity carry their own
// authorization, so `sendTransaction` is also where a relayer would plug in.
import { createPublicClient, createWalletClient, custom, http, parseAbi, type EIP1193Provider, type Hex } from 'viem';
import { CORE_ABI, type ChainAdapter } from '@mistcash/sdk';
import { chain, startBlock } from './config';

const abi = parseAbi(CORE_ABI);

export const publicClient = createPublicClient({ chain, transport: http() });

export function injectedWallet() {
  const ethereum = (window as { ethereum?: EIP1193Provider }).ethereum;
  if (!ethereum) throw new Error('No browser wallet found. Install MetaMask or another EIP-1193 wallet.');
  return createWalletClient({ chain, transport: custom(ethereum) });
}

export type Wallet = ReturnType<typeof injectedWallet>;

export function browserChain(wallet: Wallet, account: Hex): ChainAdapter {
  return {
    readContract: (address, functionName, args) =>
      publicClient.readContract({ address, abi, functionName: functionName as never, args: args as never }),
    sendTransaction: async (tx) => {
      const hash = await wallet.sendTransaction({ account, chain, to: tx.to, data: tx.data, value: tx.value });
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      return { hash, receipt: { transactionHash: hash, gasUsed: receipt.gasUsed, status: receipt.status, logs: receipt.logs } };
    },
    getEvents: (address, eventName, fromBlock = 0n) =>
      publicClient.getLogs({
        address,
        event: abi.find((i) => i.type === 'event' && i.name === eventName) as never,
        fromBlock: fromBlock > startBlock ? fromBlock : startBlock,
        toBlock: 'latest',
      }) as Promise<Array<{ args: Record<string, unknown> }>>,
  };
}
