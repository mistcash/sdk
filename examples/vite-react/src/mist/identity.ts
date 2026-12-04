// A MIST secret from a wallet signature over one fixed message. The wallet
// never reveals a key, and the same account gets the same MIST identity on
// every visit. Needs a wallet that signs deterministically (RFC 6979), as
// MetaMask and most EOA wallets do.
import { keccak256, type Hex } from 'viem';

export const SEED_MESSAGE = 'MIST identity seed v1. Sign only on a MIST app you trust.';

export async function mistSecret(signMessage: (args: { message: string }) => Promise<Hex>): Promise<string> {
  const signature = await signMessage({ message: SEED_MESSAGE });
  return (BigInt(keccak256(signature)) >> 8n).toString();
}
