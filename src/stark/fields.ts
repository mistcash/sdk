// Checks on the fields of requests and proofs, before they reach the prover, a contract or calldata.
import { isAddress, isHex, zeroAddress } from 'viem';
import type { Address, Hex } from 'viem';

export function word(v: Hex): Hex {
  if (!isHex(v, { strict: true }) || v.length !== 66) throw Error('Expected bytes32');
  return v;
}

export function amount(v: string) {
  // A 120-bit amount fits in 37 decimal digits. Bound the input before parsing.
  if (typeof v !== 'string' || v.length > 37 || !/^(0|[1-9][0-9]*)$/.test(v) || BigInt(v) >= 1n << 120n)
    throw Error('Expected a decimal string below 2^120');
  return BigInt(v);
}

export function withdrawalAddress(value: Address) {
  if (typeof value !== 'string' || !isAddress(value) || value === zeroAddress)
    throw Error('Expected a nonzero lowercase or checksummed address');
  return value;
}
