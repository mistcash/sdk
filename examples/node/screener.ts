// A deposit screener (KYT bot): deposits into a screened reserve wait in a
// queue until the screener approves them into the tx tree or rejects them.
//
//   npm run screener -- --claim   name this account the reserve's screener (needs SCREENING)
//   npm run screener -- --once    screen the queue once and exit
//   npm run screener              screen the queue every 15 seconds
//   npm run screener -- --release stop screening the reserve (deposits go straight in)
import { keccak256, toHex, zeroAddress, type Hex } from 'viem';
import { MistClient, type PendingDeposit, type ProverAdapter } from '@mistcash/sdk';
import { account, book, chainAdapter, chainId } from './lib/config.js';

// Screening never proves, so it skips loading the prover.
const noProver: ProverAdapter = {
  hash2: () => { throw new Error('The screener does not prove.'); },
  spend: () => { throw new Error('The screener does not prove.'); },
};
const client = new MistClient({ book, chainId, chain: chainAdapter, prover: noProver });
const flags = new Set(process.argv.slice(2));

if (flags.has('--claim') || flags.has('--release')) {
  const screener = flags.has('--claim') ? account.address : zeroAddress;
  await client.setReserveScreener(book.reserve, screener);
  console.log(flags.has('--claim') ? `${screener} now screens ${book.reserve}.` : `${book.reserve} is no longer screened.`);
  process.exit(0);
}

/** Your KYT check. Return a verdict and the report it rests on. */
async function screen(d: PendingDeposit): Promise<{ ok: boolean; report: Record<string, unknown> }> {
  const blocked = (process.env.BLOCKED_DEPOSITORS ?? '').toLowerCase().split(',');
  const ok = !blocked.includes(d.depositor.toLowerCase());
  return { ok, report: { depositor: d.depositor, amount: d.amount.toString(), ok, at: new Date().toISOString() } };
}

// Evidence is a bytes32 commitment to your off-chain record of the decision.
const evidenceOf = (reports: unknown[]): Hex => keccak256(toHex(JSON.stringify(reports)));

async function tick() {
  const queue = await client.queuedDeposits(book.reserve, BigInt(process.env.START_BLOCK ?? 0));
  if (!queue.length) return;
  const verdicts = await Promise.all(queue.map(async (d) => ({ d, ...(await screen(d)) })));
  const approve = verdicts.filter((v) => v.ok);
  const reject = verdicts.filter((v) => !v.ok);
  // Store the reports wherever your compliance records live; the evidence hash points to them.
  if (approve.length) {
    await client.approveDeposits(approve.map((v) => v.d.depositId), evidenceOf(approve.map((v) => v.report)));
    console.log(`Approved ${approve.map((v) => v.d.depositId).join(', ')}`);
  }
  if (reject.length) {
    await client.rejectDeposits(reject.map((v) => v.d.depositId), evidenceOf(reject.map((v) => v.report)));
    console.log(`Rejected ${reject.map((v) => v.d.depositId).join(', ')}`);
  }
}

await tick();
if (!flags.has('--once')) setInterval(() => tick().catch(console.error), 15_000);
