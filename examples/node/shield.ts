// Shield and unshield: join the reserve, deposit tokens into a private note,
// then withdraw them back to the public account.
//
//   npm run shield -- 1.5            deposit 1.5, then withdraw it
//   npm run shield -- withdraw 1.5   withdraw only (e.g. once a screener approved the deposit)
//   npm run shield -- reclaim        take back deposits a screener rejected or has not decided
//
// With RESERVE_SERVICE_URL set, the join goes through reserve-service.ts.
// Without it, PRIVATE_KEY plays the reserve too, as the admin of a local
// deployment does.
import { erc20Abi, formatUnits, parseUnits } from 'viem';
import { MistClient, rand } from '@mistcash/sdk';
import { loadProver } from '@mistcash/sdk/prover';
import { account, book, chainAdapter, chainId, publicClient } from './lib/config.js';
import { mistSecret } from './lib/identity.js';
import { reserveHalf } from './lib/reserve.js';
import { fileStore, loadWallet, saveWallet } from './lib/wallet-file.js';

const WALLET = `.data/wallet-${account.address}.json`;
const ME = 'me (MIST)'; // `me` is the public account; `me (MIST)` its private identity

const prover = await loadProver(); // reads mist.wasm from the package
const secret = await mistSecret((m) => account.signMessage(m));

const client = new MistClient({
  book,
  chainId,
  chain: chainAdapter,
  prover,
  store: fileStore(WALLET),
  secretOf: () => secret,
  addressOf: () => account.address,
  callbacks: { onProgress: (stage) => console.log(`… ${stage}`) },
});
await loadWallet(client, WALLET);

if (process.argv[2] === 'reclaim') {
  await client.refreshScreening();
  for (const note of client.notes.filter((n) => n.screening === 'pending' || n.screening === 'rejected')) {
    await client.reclaimDeposit(note.depositId!);
    console.log(`Reclaimed deposit ${note.depositId}.`);
  }
  saveWallet(client, WALLET);
  process.exit(0);
}

const decimals = await publicClient.readContract({ address: book.token, abi: erc20Abi, functionName: 'decimals' });
const withdrawOnly = process.argv[2] === 'withdraw';
// A note's amount is a uint64: at 18 decimals, one note holds at most ~18.4 tokens.
const amount = parseUnits(process.argv[withdrawOnly ? 3 : 2] ?? '1', decimals);

// 1. Join. A reserve with members only lets members spend.
if (!(await client.isMember(book.reserve, ME))) {
  const half = await reserveHalf(prover);
  await client.join({ id: ME, reserve: book.reserve, ...half });
  saveWallet(client, WALLET);
  console.log('Joined the reserve.');
}

// 2. Deposit: approve + Chamber.deposit, into a note only this wallet can open.
if (!withdrawOnly) {
  const note = await client.deposit({ reserve: book.reserve, id: ME, amount, blinding: rand() });
  saveWallet(client, WALLET);
  if (note.screening === 'pending') {
    console.log(`Deposit ${note.depositId} waits for the reserve's screener. Once approved: npm run shield -- withdraw ${formatUnits(amount, decimals)}`);
    process.exit(0);
  }
  console.log(`Deposited ${formatUnits(amount, decimals)} into note ${note.hash}.`);
}

// Screened deposits become spendable once approved.
await client.refreshScreening();
saveWallet(client, WALLET);

// 3. Withdraw it back to the public account. Proving takes a few seconds.
const { receipt, secs } = await client.spend({ id: ME, amount: 0n, withdraw: amount, withdrawTo: 'me', reserve: book.reserve });
saveWallet(client, WALLET);
console.log(`Withdrew in ${receipt.transactionHash} (proved in ${secs.toFixed(1)}s).`);
console.log(`Private balance: ${formatUnits(client.total(client.unspent(book.reserve, ME)), decimals)}`);
