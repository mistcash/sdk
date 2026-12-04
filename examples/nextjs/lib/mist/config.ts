import { defineChain, type Hex } from 'viem';
import type { AddressBook } from '@mistcash/sdk';

// NEXT_PUBLIC_ variables are inlined at build time, so each is read by name.
export const book: AddressBook = {
  chamber: process.env.NEXT_PUBLIC_CHAMBER as Hex,
  registrar: process.env.NEXT_PUBLIC_REGISTRAR as Hex,
  reserve: process.env.NEXT_PUBLIC_RESERVE as Hex,
  token: process.env.NEXT_PUBLIC_TOKEN as Hex,
  verifier: process.env.NEXT_PUBLIC_VERIFIER as Hex,
};

export const chain = defineChain({
  id: Number(process.env.NEXT_PUBLIC_CHAIN_ID),
  name: `chain ${process.env.NEXT_PUBLIC_CHAIN_ID}`,
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: [process.env.NEXT_PUBLIC_RPC_URL as string] } },
});

export const startBlock = BigInt(process.env.NEXT_PUBLIC_START_BLOCK ?? 0);
/** The reserve's join service: this app's own route handlers. */
export const reserveServiceUrl = '/api';
