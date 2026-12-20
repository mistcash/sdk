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
import { quoteStarkWithdrawal } from '../src/stark/index.js';
import { starkChamberAbi, starkReserveAbi } from '../src/stark/abi.generated.js';

const chamber = '0x1111111111111111111111111111111111111111';
const reserve = '0x2222222222222222222222222222222222222222';
const asset = getAddress('0x188a0e709ac564cd59f156eafa7121aab114def5');
const caller = getAddress('0x787bc77f1700dce0f8c1581c18a12d3153d1b150');
const badChecksum = '0x787bc77F1700DCE0f8c1581c18A12d3153D1b150';
const inputs = {
  withdraw_reserve: reserve,
  withdraw_asset: asset,
  withdraw_amount: '19999',
  withdraw_to: caller,
} as const;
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
  it('applies the gross cap to proof withdrawals at one block', async () => {
    const { client, policy, calls } = provider();
    const payout = { blockNumber: 66n, gross: 19999n, fee: 49n, net: 19950n, feeBps: 25n };
    await expect(quoteStarkWithdrawal(client, chamber, spend)).rejects.toThrow(/cap/);
    expect(calls()).toBe(6);
    policy.assetMaxAmount = 19999n;
    expect(await quoteStarkWithdrawal(client, chamber, spend))
      .toEqual({ ...payout, cap: 19999n, capApplies: true });
    policy.assetMaxAmount = 0n;
    expect((await quoteStarkWithdrawal(client, chamber, spend)).net).toBe(19950n);
  });

  it('checks pauses and fees, including a fee that rounds down to zero', async () => {
    const { client, policy } = provider();
    const quote = () => quoteStarkWithdrawal(client, chamber, spend);
    policy.assetMaxAmount = 0n;
    policy.feeBps = 10001n;
    await expect(quote()).rejects.toThrow(/Invalid reserve fee/);
    policy.feeBps = 10000n;
    expect((await quote()).net).toBe(0n);
    policy.feeVault = 0n;
    policy.feeBps = 1n;
    const small = { ...spend, inputs: { ...inputs, withdraw_amount: '1' } };
    await expect(quoteStarkWithdrawal(client, chamber, small)).rejects.toThrow(/vault/);
    policy.feeBps = 0n;
    expect((await quote()).net).toBe(19999n);
    policy.spendsPaused = 1n;
    await expect(quote()).rejects.toThrow(/paused/);
  });

  it('refuses obsolete withdrawal methods before any RPC call', async () => {
    const { client, calls } = provider();
    // @ts-expect-error A JavaScript caller may still pass the removed kind.
    await expect(quoteStarkWithdrawal(client, chamber, { kind: 'publicExit' })).rejects.toThrow(/method/);
    expect(calls()).toBe(0);
  });

  it('rejects invalid addresses and amounts before any RPC call', async () => {
    const { client, calls } = provider();
    await expect(quoteStarkWithdrawal(client, badChecksum, spend)).rejects.toThrow(/address/);
    for (const invalid of [zeroAddress, badChecksum, '0x01'] as const) {
      for (const changes of [{ withdraw_asset: invalid }, { withdraw_reserve: invalid }]) {
        await expect(quoteStarkWithdrawal(client, chamber, { ...spend, inputs: { ...inputs, ...changes } }))
          .rejects.toThrow(/address/);
      }
    }
    for (const withdraw_to of [zeroAddress, badChecksum, '0x01'] as const) {
      await expect(quoteStarkWithdrawal(client, chamber, { ...spend, inputs: { ...inputs, withdraw_to } }))
        .rejects.toThrow(/address/);
    }
    for (const withdraw_amount of ['0', '-1', '01', '0x01', String(1n << 120n)]) {
      await expect(quoteStarkWithdrawal(client, chamber, { ...spend, inputs: { ...inputs, withdraw_amount } }))
        .rejects.toThrow(/positive|decimal/);
    }
    expect(calls()).toBe(0);
  });
});
