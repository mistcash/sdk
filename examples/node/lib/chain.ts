// A viem-backed ChainAdapter: the only transport glue MistClient needs.
import { parseAbi, type PublicClient, type WalletClient, type Account, type Chain, type Transport } from 'viem';
import { CORE_ABI, type ChainAdapter, type Hex } from '@mistcash/sdk';

// Every read, write and event MistClient uses: Chamber, Reserve, the
// registrar, the token and deposit screening.
export const abi = parseAbi(CORE_ABI);

export function viemChain(
  publicClient: PublicClient,
  walletClient: WalletClient<Transport, Chain, Account>,
  /** First block of the deployment, so event scans skip the chain's history. */
  startBlock = 0n,
): ChainAdapter {
  return {
    readContract: (address, functionName, args) =>
      publicClient.readContract({ address, abi, functionName: functionName as never, args: args as never }),

    sendTransaction: async (tx) => {
      const hash = await walletClient.sendTransaction({ to: tx.to, data: tx.data, value: tx.value });
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      // deposit() and spend() read the Chamber's events from the logs, and a
      // 'reverted' status fails the call.
      return {
        hash,
        receipt: { transactionHash: hash, gasUsed: receipt.gasUsed, status: receipt.status, logs: receipt.logs },
      };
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

export type { Hex };
