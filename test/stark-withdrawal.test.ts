import { describe, expect, it } from 'vitest';
import {
  createPublicClient,
  custom,
  decodeFunctionData,
  getAddress,
  size,
  toHex,
  zeroAddress,
} from 'viem';
import {
  quoteStarkWithdrawal,
  walletOwner,
} from '../src/stark/index.js';
import { starkChamberAbi, starkReserveAbi } from '../src/stark/abi.generated.js';

const chamber = '0x1111111111111111111111111111111111111111';
const reserve = '0x2222222222222222222222222222222222222222';
const asset = getAddress('0x188a0e709ac564cd59f156eafa7121aab114def5');
const caller = getAddress('0x787bc77f1700dce0f8c1581c18a12d3153d1b150');
const badChecksum = '0x787bc77F1700DCE0f8c1581c18A12d3153D1b150';
const note = { reserve, asset, owner: walletOwner(caller), amount: '19999', blinding: toHex(123n, { size: 32 }) } as const;
const inputs = {
  withdraw_reserve: reserve,
  withdraw_asset: asset,
  withdraw_amount: note.amount,
  withdraw_to: caller,
} as const;
const opening = { kind: 'publicExit', note, caller } as const;
const spend = { kind: 'handleZkp', inputs } as const;

function provider() {
  const policy: Record<string, bigint> = {
    spendsPaused: 0n,
    assetMaxAmount: 19998n,
    feeBps: 25n,
    FEE_DENOMINATOR: 10000n,
    feeVault: 1n,
  };
  let calls = 0;
  const client = createPublicClient({
    transport: custom({
      request: async ({ method, params }) => {
        calls++;
        if (method === 'eth_blockNumber') return '0x42';
        expect(method).toBe('eth_call');
        const [{ to, data }, block] = params;
        expect(block).toBe('0x42');
        const { functionName, args } = decodeFunctionData({ abi: [...starkChamberAbi, ...starkReserveAbi], data });
        expect(to).toBe(functionName === 'spendsPaused' ? chamber : reserve);
        // The RPC learns the asset, reserve and Chamber. Never send the note, amount or recipient.
        expect(size(data)).toBe(functionName === 'assetMaxAmount' ? 36 : 4);
        expect(args ?? []).toEqual(functionName === 'assetMaxAmount' ? [asset] : []);
        return toHex(policy[functionName], { size: 32 });
      },
    }),
  });
  return { client, policy, calls: () => calls };
}

describe('STwo withdrawal quotes', () => {
  it('applies the gross cap only to ordinary proof withdrawals at one block', async () => {
    const { client, policy, calls } = provider();
    const payout = { blockNumber: 66n, gross: 19999n, fee: 49n, net: 19950n, feeBps: 25n };
    expect(await quoteStarkWithdrawal(client, chamber, opening))
      .toEqual({ ...payout, cap: 19998n, capApplies: false });
    expect(calls()).toBe(6);
    await expect(quoteStarkWithdrawal(client, chamber, spend)).rejects.toThrow(/cap/);
    policy.assetMaxAmount = 19999n;
    expect(await quoteStarkWithdrawal(client, chamber, spend))
      .toEqual({ ...payout, cap: 19999n, capApplies: true });
    policy.assetMaxAmount = 0n;
    expect((await quoteStarkWithdrawal(client, chamber, spend)).net).toBe(19950n);
  });

  it('quotes the full proof exit above the cap with the ordinary fee and pause', async () => {
    const { client, policy } = provider();
    const zero = toHex(0n, { size: 32 });
    const exit = { kind: 'proofExit', inputs: {
      ...inputs, nullifier1: toHex(1n, { size: 32 }), nullifier2: zero,
      new_note1: zero, new_note2: zero, transactions_root: zero, state_root: zero,
      owner: zero, tx_payload: zero, auth_done: 1, auditor_data: '0x',
    } } as const;
    policy.assetMaxAmount = 1n;
    expect(await quoteStarkWithdrawal(client, chamber, exit)).toMatchObject({ capApplies: false, net: 19950n });
    await expect(quoteStarkWithdrawal(client, chamber, {
      ...exit, inputs: { ...exit.inputs, new_note1: toHex(2n, { size: 32 }) },
    })).rejects.toThrow(/exit/);
    policy.spendsPaused = 1n;
    await expect(quoteStarkWithdrawal(client, chamber, exit)).rejects.toThrow(/paused/);
  });

  it('checks pauses and fees on both paths, including a fee that rounds down to zero', async () => {
    for (const request of [opening, spend]) {
      const { client, policy } = provider();
      const quote = () => quoteStarkWithdrawal(client, chamber, request);
      policy.assetMaxAmount = 0n;
      policy.feeBps = 10001n;
      await expect(quote()).rejects.toThrow(/Invalid reserve fee/);
      policy.feeBps = 10000n;
      expect((await quote()).net).toBe(0n);
      policy.feeVault = 0n;
      policy.feeBps = 1n;
      const small = request.kind === 'publicExit'
        ? { ...opening, note: { ...note, amount: '1' } }
        : { ...spend, inputs: { ...inputs, withdraw_amount: '1' } };
      await expect(quoteStarkWithdrawal(client, chamber, small)).rejects.toThrow(/vault/);
      policy.feeBps = 0n;
      expect((await quote()).net).toBe(19999n);
      policy.spendsPaused = 1n;
      await expect(quote()).rejects.toThrow(/paused/);
    }
  });

  it('refuses malformed openings, non-wallet owners and invalid recipients before any RPC call', async () => {
    const { client, calls } = provider();
    for (const changes of [
      { owner: toHex(1n << 255n, { size: 32 }) },
      { owner: walletOwner(reserve) },
      { owner: '0xab' },
      { blinding: '0x01' },
      { amount: '0' },
      { amount: '01' },
      { amount: String(1n << 120n) },
      { reserve: zeroAddress },
      { asset: badChecksum },
    ] as const) {
      await expect(quoteStarkWithdrawal(client, chamber, { ...opening, note: { ...note, ...changes } }))
        .rejects.toThrow();
    }
    await expect(quoteStarkWithdrawal(client, badChecksum, opening)).rejects.toThrow(/address/);
    await expect(quoteStarkWithdrawal(client, chamber, { ...opening, caller: badChecksum })).rejects.toThrow(/address/);
    for (const withdraw_to of [zeroAddress, badChecksum, '0x01'] as const) {
      await expect(quoteStarkWithdrawal(client, chamber, { ...spend, inputs: { ...inputs, withdraw_to } }))
        .rejects.toThrow(/address/);
    }
    for (const withdraw_amount of ['0', '-1', '0x01', String(1n << 120n)]) {
      await expect(quoteStarkWithdrawal(client, chamber, { ...spend, inputs: { ...inputs, withdraw_amount } }))
        .rejects.toThrow(/positive|decimal/);
    }
    expect(calls()).toBe(0);
  });
});
