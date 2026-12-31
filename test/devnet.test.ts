import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { decodeFunctionData, getContractAddress, parseTransaction, recoverTransactionAddress } from 'viem';
import type { Address, Hex, TransactionSerialized } from 'viem';
import { mnemonicToAccount } from 'viem/accounts';
import { starkReserveAbi } from '../src/stark/abi.generated.js';
import { starkConfigIds, starkProfiles } from '../src/stark/index.js';

type Devnet = {
  core: string;
  airId: Hex;
  configId: Hex;
  chain: { chainId: number; hardfork: string; gasLimit: number; timestamp: number };
  book: Record<'chamber' | 'verifier' | 'reserve' | 'defaultReserve' | 'token', Address> & {
    profile: { configId: Hex };
    verifierModules: { SpendAirModule: Address };
    readyBlock: number;
  };
  transactions: TransactionSerialized[];
};
const json = <T>(path: string) => JSON.parse(readFileSync(new URL('../' + path, import.meta.url), 'utf8')) as T;
const devnet = json<Devnet>('devnet/devnet.json');
const deployer = mnemonicToAccount('test test test test test test test test test test test junk').address;

it('deploys the contracts this prover was built for', () => {
  const manifest = json<{ builtFrom: { commit: string } }>('wasm/stark.json');
  expect(devnet.core).toBe(manifest.builtFrom.commit);
  expect(devnet.airId).toBe(starkProfiles.P100.airId);
  expect(devnet.configId).toBe(starkConfigIds.P100);
  expect(devnet.book.profile.configId).toBe(starkConfigIds.P100);
});

it('holds one run of transactions that only the public Anvil deployer signed', async () => {
  const created = new Map<string, Hex>();
  for (const [nonce, serialized] of devnet.transactions.entries()) {
    const tx = parseTransaction(serialized);
    expect(await recoverTransactionAddress({ serializedTransaction: serialized })).toBe(deployer);
    expect(tx.chainId).toBe(31337);
    expect(tx.nonce ?? 0).toBe(nonce);
    if (!tx.to) created.set(getContractAddress({ from: deployer, nonce: BigInt(nonce) }), tx.data!);
  }
  const { book, transactions } = devnet;
  expect(devnet.chain.chainId).toBe(31337);
  expect(book.readyBlock).toBeLessThanOrEqual(transactions.length);
  for (const address of [book.chamber, book.verifier, book.token, book.verifierModules.SpendAirModule])
    expect([...created.keys()]).toContain(address);
  // The verifier is created with the profile, whose first field is the AIR ID.
  expect(created.get(book.verifier)).toContain(starkProfiles.P100.airId.slice(2));
  // Both reserves are created by the Chamber, so check a call each one gets.
  const calls = transactions.map((raw) => parseTransaction(raw)).filter(({ to }) => to);
  for (const reserve of [book.reserve, book.defaultReserve]) {
    const names = calls
      .filter(({ to }) => to!.toLowerCase() === reserve.toLowerCase())
      .map(({ data }) => decodeFunctionData({ abi: starkReserveAbi, data: data! }).functionName);
    expect(names).toContain('setAssetMinDeposit');
  }
});
