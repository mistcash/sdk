// Reads the deployment and the signing account from the environment (.env).
import { createPublicClient, createWalletClient, defineChain, http, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import type { AddressBook } from '@mistcash/sdk';
import { viemChain } from './chain.js';

export function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name} in .env (see .env.example).`);
  return value;
}

export const book: AddressBook = {
  chamber: env('CHAMBER') as Hex,
  registrar: env('REGISTRAR') as Hex,
  reserve: env('RESERVE') as Hex,
  token: env('TOKEN') as Hex,
  verifier: env('VERIFIER') as Hex,
};

export const chainId = Number(env('CHAIN_ID'));
const rpcUrl = env('RPC_URL');
const chain = defineChain({
  id: chainId,
  name: `chain ${chainId}`,
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: [rpcUrl] } },
});

export const privateKey = env('PRIVATE_KEY') as Hex;
export const account = privateKeyToAccount(privateKey);
export const publicClient = createPublicClient({ chain, transport: http(rpcUrl) });
export const walletClient = createWalletClient({ chain, transport: http(rpcUrl), account });
export const chainAdapter = viemChain(publicClient, walletClient, BigInt(process.env.START_BLOCK ?? 0));
