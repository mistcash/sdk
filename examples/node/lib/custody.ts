// Server-held MIST identities: one secret per identity, all derived from a
// single master seed. Back up the seed and the wallet file; the seed alone
// does not hold the notes' blindings.
import { concat, isAddress, keccak256, toHex, type Hex } from 'viem';

export function custodialSecrets(masterSeed: Hex) {
  const cache = new Map<string, string>();
  return (id: string): string => {
    let secret = cache.get(id);
    if (!secret) {
      secret = (BigInt(keccak256(concat([masterSeed, toHex(`mist/custody/${id}`)]))) >> 8n).toString();
      cache.set(id, secret);
    }
    return secret;
  };
}

/** `addressOf` for withdrawals: a `withdrawTo` that is an address pays that address. */
export const addressOr = (fallback: Hex) => (name: string): Hex => (isAddress(name) ? name : fallback);
