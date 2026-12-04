import { defineChain, type Hex } from 'viem';
import type { AddressBook } from '@mistcash/sdk';

const env = import.meta.env;

export const book: AddressBook = {
  chamber: env.VITE_CHAMBER as Hex,
  registrar: env.VITE_REGISTRAR as Hex,
  reserve: env.VITE_RESERVE as Hex,
  token: env.VITE_TOKEN as Hex,
  verifier: env.VITE_VERIFIER as Hex,
};

export const chain = defineChain({
  id: Number(env.VITE_CHAIN_ID),
  name: `chain ${env.VITE_CHAIN_ID}`,
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: [env.VITE_RPC_URL as string] } },
});

export const startBlock = BigInt(env.VITE_START_BLOCK ?? 0);
export const reserveServiceUrl = env.VITE_RESERVE_SERVICE_URL as string;
