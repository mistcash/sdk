import { describe, expect, it } from 'vitest';
import { decodeFunctionData, parseAbi } from 'viem';
import { MistClient } from '../src/client.js';
import { SCREENING_ABI } from '../src/contracts.js';
import type { ChainAdapter, Hex, SentTx } from '../src/types.js';
import { depositQueuedLog, noteAppendedLog } from './helpers/chamber-logs.js';

const BOOK = {
  chamber: '0x1111111111111111111111111111111111111111' as Hex,
  registrar: '0x2222222222222222222222222222222222222222' as Hex,
  reserve: '0x3333333333333333333333333333333333333333' as Hex,
  token: '0x4444444444444444444444444444444444444444' as Hex,
  verifier: '0x5555555555555555555555555555555555555555' as Hex,
};
const ME = '0x6666666666666666666666666666666666666666' as Hex;
const SCREENER = '0x7777777777777777777777777777777777777777' as Hex;
const NOTE = 4242n;
const SCREENING = parseAbi(SCREENING_ABI);

/** A DepositQueued log as the Chamber emits it. */
const queuedLog = (depositId: bigint, address: Hex = BOOK.chamber) =>
  depositQueuedLog(address, { depositId, noteHash: NOTE, reserve: BOOK.reserve, depositor: ME, asset: BOOK.token, amount: 100n });

/** A NoteAppended log: what an unscreened deposit emits instead. */
const appendedLog = (index: bigint) => noteAppendedLog(BOOK.chamber, index, NOTE);

/** Chain with one screened reserve and a mutable queue/tree. */
function screenedChain(opts: { screener?: Hex; queue?: Record<string, number>; tree?: bigint[]; reverts?: boolean } = {}) {
  const sent: Array<{ to: Hex; data: Hex }> = [];
  const queue = opts.queue ?? {};
  const tree = opts.tree ?? [];
  const chain: ChainAdapter = {
    readContract: async (_addr, fn, args) => {
      if (fn === 'reserveScreeners') {
        if (opts.reverts) throw new Error('execution reverted');
        return opts.screener ?? SCREENER;
      }
      if (fn === 'pendingDeposits') {
        const id = String(args?.[0]);
        return [ME, queue[id] ?? 0, BOOK.reserve, BOOK.token, 100n, NOTE];
      }
      if (fn === 'noteIndexPlusOne') return BigInt(tree.indexOf(args?.[0] as bigint) + 1);
      if (fn === 'reserveAssetMinDeposit') return 1n;
      return 0n;
    },
    sendTransaction: async (tx): Promise<SentTx> => {
      sent.push(tx);
      const isDeposit = tx.to === BOOK.chamber && sent.length === 2;
      const screened = !opts.reverts && BigInt(opts.screener ?? SCREENER) !== 0n;
      const logs = !isDeposit ? [] : screened ? [queuedLog(99n, BOOK.token), queuedLog(7n)] : [appendedLog(3n)];
      return { receipt: { transactionHash: '0xabc', logs } };
    },
  };
  return { chain, sent, queue, tree };
}

const prover = { hash2: () => '123', spend: async () => ({}) as never };

function client(chain: ChainAdapter) {
  return new MistClient({ book: BOOK, chainId: 31337, chain, prover, secretOf: () => 's', addressOf: () => ME });
}

describe('deposit screening', () => {
  it('marks a screened deposit pending with its deposit id', async () => {
    const { chain } = screenedChain();
    const c = client(chain);
    const note = await c.deposit({ reserve: BOOK.reserve, id: 'alice', amount: 100n, blinding: '9' });
    expect(note).toMatchObject({ screening: 'pending', depositId: '7', hash: String(NOTE) });
    expect(c.unspent(BOOK.reserve, 'alice')).toEqual([]);
  });

  it('leaves unscreened deposits spendable', async () => {
    for (const env of [{ screener: '0x0000000000000000000000000000000000000000' as Hex }, { reverts: true }]) {
      const c = client(screenedChain(env).chain);
      const note = await c.deposit({ reserve: BOOK.reserve, id: 'alice', amount: 100n, blinding: '9' });
      expect(note.screening).toBeUndefined();
      expect(c.unspent(BOOK.reserve, 'alice')).toEqual([note]);
    }
  });

  it('isScreened reads the reserve screener, and says no on a Chamber without screening', async () => {
    expect(await client(screenedChain().chain).isScreened(BOOK.reserve)).toBe(true);
    expect(await client(screenedChain({ screener: '0x0000000000000000000000000000000000000000' }).chain).isScreened(BOOK.reserve)).toBe(false);
    expect(await client(screenedChain({ reverts: true }).chain).isScreened(BOOK.reserve)).toBe(false);
  });

  it('throws when a screened deposit receipt has no DepositQueued', async () => {
    const { chain } = screenedChain();
    // The adapter passes logs, but none from the Chamber.
    const c = client({ ...chain, sendTransaction: async () => ({ receipt: { transactionHash: '0xabc', logs: [] } }) });
    await expect(c.deposit({ reserve: BOOK.reserve, id: 'alice', amount: 100n, blinding: '9' })).rejects.toThrow(
      'no NoteAppended or DepositQueued log',
    );
    expect(c.notes).toEqual([]);
  });

  it('reads a queue entry', async () => {
    const c = client(screenedChain({ queue: { '7': 2 } }).chain);
    expect(await c.pendingDeposit(7n)).toEqual({
      depositId: '7', depositor: ME, status: 'rejected', reserve: BOOK.reserve, asset: BOOK.token, amount: 100n, noteHash: String(NOTE),
    });
  });

  it('refreshes approved, rejected and reclaimed notes', async () => {
    const env = screenedChain({ queue: { '7': 1 } });
    const c = client(env.chain);
    const note = await c.deposit({ reserve: BOOK.reserve, id: 'alice', amount: 100n, blinding: '9' });

    await c.refreshScreening();
    expect(note.screening).toBe('pending');

    env.queue['7'] = 2;
    await c.refreshScreening();
    expect(note.screening).toBe('rejected');

    env.queue['7'] = 0;
    await c.refreshScreening();
    expect(note.screening).toBe('reclaimed');

    note.screening = 'pending';
    env.tree.push(1n, NOTE);
    await c.refreshScreening();
    expect(note.screening).toBeUndefined();
    // Approval appended it at index 1, which fixes its tx tree.
    expect(note.txIndex).toBe(1);
    expect(c.unspent(BOOK.reserve, 'alice')).toEqual([note]);
  });

  it('reads a rejected deposit that left the queue as reclaimed, even when its note is in the tree', async () => {
    // Rejection is final. A duplicate of an approved note is rejected
    // (DepositDuplicateRejected) while its twin's hash sits in the tree;
    // once reclaimed, its funds are gone and it must not look approved.
    const env = screenedChain({ queue: { '7': 2 } });
    const c = client(env.chain);
    const note = await c.deposit({ reserve: BOOK.reserve, id: 'alice', amount: 100n, blinding: '9' });
    await c.refreshScreening();
    expect(note.screening).toBe('rejected');

    env.queue['7'] = 0;
    env.tree.push(NOTE);
    await c.refreshScreening();
    expect(note.screening).toBe('reclaimed');
    expect(c.unspent(BOOK.reserve, 'alice')).toEqual([]);
  });

  it('reads a pending deposit that left the queue by its DepositApproved event, not by a twin note in the tree', async () => {
    // Two deposits can carry one note hash. While the twin's note sits in a
    // tx tree, a deposit reclaimed straight from pending must not look
    // approved: only a DepositApproved event for its own id says that.
    const env = screenedChain({ queue: { '7': 1 } });
    const approvals: Array<{ args: Record<string, unknown> }> = [];
    const c = client({ ...env.chain, getEvents: async (_a, name) => (name === 'DepositApproved' ? approvals : []) });
    const note = await c.deposit({ reserve: BOOK.reserve, id: 'alice', amount: 100n, blinding: '9' });

    env.queue['7'] = 0;
    env.tree.push(NOTE);
    await c.refreshScreening();
    expect(note.screening).toBe('reclaimed');
    expect(c.unspent(BOOK.reserve, 'alice')).toEqual([]);

    note.screening = 'pending';
    approvals.push({ args: { depositId: 99n } }, { args: { depositId: 7n } });
    await c.refreshScreening();
    expect(note.screening).toBeUndefined();
    expect(note.txIndex).toBe(0);
    expect(c.unspent(BOOK.reserve, 'alice')).toEqual([note]);
  });

  it('reclaims a deposit', async () => {
    const env = screenedChain();
    const c = client(env.chain);
    const note = await c.deposit({ reserve: BOOK.reserve, id: 'alice', amount: 100n, blinding: '9' });
    await c.reclaimDeposit('7');
    const last = env.sent.at(-1)!;
    expect(last.to).toBe(BOOK.chamber);
    expect(decodeFunctionData({ abi: SCREENING, data: last.data })).toEqual({ functionName: 'reclaimDeposit', args: [7n] });
    expect(note.screening).toBe('reclaimed');
  });

  it('sets a reserve screener on the reserve, which pushes it to the Chamber', async () => {
    // Chamber.setReserveScreener accepts only a registered Reserve; a
    // SCREENING holder calls Reserve.setScreener.
    const env = screenedChain();
    await client(env.chain).setReserveScreener(BOOK.reserve, SCREENER);
    expect(env.sent[0].to).toBe(BOOK.reserve);
    expect(decodeFunctionData({ abi: SCREENING, data: env.sent[0].data })).toEqual({
      functionName: 'setScreener', args: [SCREENER],
    });
  });

  it('lists only live queued deposits for a reserve', async () => {
    const env = screenedChain({ queue: { '1': 1, '2': 0, '3': 2, '4': 1 } });
    const other = '0x8888888888888888888888888888888888888888';
    const events = [
      { args: { depositId: 1n, reserve: BOOK.reserve } },
      { args: { depositId: 2n, reserve: BOOK.reserve } },
      { args: { depositId: 3n, reserve: BOOK.reserve } },
      { args: { depositId: 4n, reserve: other } },
    ];
    const c = client({ ...env.chain, getEvents: async (_a, name) => (name === 'DepositQueued' ? events : []) });
    expect((await c.queuedDeposits(BOOK.reserve)).map((d) => d.depositId)).toEqual(['1']);
    expect((await c.queuedDeposits()).map((d) => d.depositId)).toEqual(['1', '4']);
    await expect(client(env.chain).queuedDeposits()).rejects.toThrow(/getEvents/);
  });

  it('approves and rejects batches with evidence', async () => {
    const env = screenedChain();
    const c = client(env.chain);
    const evidence = `0x${'ab'.repeat(32)}` as Hex;
    await c.approveDeposits(['1', 2n], evidence);
    await c.rejectDeposits([3n], evidence);
    expect(env.sent.map((tx) => decodeFunctionData({ abi: SCREENING, data: tx.data }))).toEqual([
      { functionName: 'approveDeposits', args: [[1n, 2n], evidence] },
      { functionName: 'rejectDeposits', args: [[3n], evidence] },
    ]);
  });
});
