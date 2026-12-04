// A MIST secret from a wallet signature over one fixed message: the same
// account gets the same MIST identity in a script and in a browser wallet,
// and no private key is ever read. Needs a wallet that signs
// deterministically (RFC 6979), as viem's local accounts and MetaMask do.
import { keccak256, type Hex } from 'viem';

export const SEED_MESSAGE = 'MIST identity seed v1. Sign only on a MIST app you trust.';

export async function mistSecret(signMessage: (args: { message: string }) => Promise<Hex>): Promise<string> {
  const signature = await signMessage({ message: SEED_MESSAGE });
  // A field element: keccak, shifted under the BN254 modulus.
  return (BigInt(keccak256(signature)) >> 8n).toString();
}
