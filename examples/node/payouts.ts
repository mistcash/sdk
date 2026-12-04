// Custodial payouts: a treasury identity pays a user's identity privately,
// then the user cashes out to any address. Both identities live on this
// server; on-chain, the payment is a proof with no amounts or owners in it.
//
//   npm run payouts -- <user-id> <amount> <cash-out address>
//
// MIST-owned spends carry their own authorization, so any account can submit
// them: this server's wallet acts as its own relayer and pays the gas.
import { erc20Abi, formatUnits, parseUnits, type Hex } from 'viem';
import { MistClient, rand } from '@mistcash/sdk';
import { loadProver } from '@mistcash/sdk/prover';
import { account, book, chainAdapter, chainId, env, publicClient } from './lib/config.js';
import { addressOr, custodialSecrets } from './lib/custody.js';
import { reserveHalf } from './lib/reserve.js';
import { fileStore, loadWallet, saveWallet } from './lib/wallet-file.js';

const [userId = 'user-42', amountArg = '0.5', cashOut = account.address] = process.argv.slice(2);
const WALLET = '.data/custody.json';
const TREASURY = 'treasury (MIST)';
const USER = `${userId} (MIST)`;

const prover = await loadProver();
const client = new MistClient({
  book,
  chainId,
  chain: chainAdapter,
  prover,
  store: fileStore(WALLET),
  secretOf: custodialSecrets(env('MASTER_SEED') as Hex),
  addressOf: addressOr(account.address),
  callbacks: { onProgress: (stage) => console.log(`… ${stage}`) },
});
await loadWallet(client, WALLET);

const decimals = await publicClient.readContract({ address: book.token, abi: erc20Abi, functionName: 'decimals' });
const amount = parseUnits(amountArg, decimals);
const fmt = (v: bigint) => formatUnits(v, decimals);

// Every spender at a reserve with members must have joined it.
async function ensureMember(id: string) {
  if (await client.isMember(book.reserve, id)) return;
  const half = await reserveHalf(prover);
  await client.join({ id, reserve: book.reserve, ...half });
  saveWallet(client, WALLET);
}

// 1. Fund the treasury when it holds too little.
await ensureMember(TREASURY);
const treasury = () => client.total(client.unspent(book.reserve, TREASURY));
if (treasury() < amount) {
  await client.deposit({ reserve: book.reserve, id: TREASURY, amount: amount - treasury(), blinding: rand() });
  saveWallet(client, WALLET);
}
console.log(`Treasury holds ${fmt(treasury())}.`);

// 2. Pay the user. The user's note and the treasury's change both come back
// as local notes.
await client.spend({ id: TREASURY, amount, to: USER, reserve: book.reserve });
saveWallet(client, WALLET);
console.log(`Paid ${fmt(amount)} to ${USER}.`);

// 3. The user cashes out to a public address.
await ensureMember(USER);
const { receipt } = await client.spend({ id: USER, amount: 0n, withdraw: amount, withdrawTo: cashOut, reserve: book.reserve });
saveWallet(client, WALLET);
console.log(`${USER} withdrew ${fmt(amount)} to ${cashOut} in ${receipt.transactionHash}.`);
