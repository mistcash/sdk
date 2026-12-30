import { zeroAddress } from 'viem';
import type { Address, PublicClient } from 'viem';
import { chamberCalls, reserveCalls } from './bindings.generated.js';
import { amount, withdrawalAddress } from './fields.js';
import type { SpendInputs } from './index.js';

export type StarkWithdrawal = {
  kind: 'handleZkp';
  inputs: Pick<SpendInputs, 'withdraw_reserve' | 'withdraw_asset' | 'withdraw_amount' | 'withdraw_to'>;
};

function withdrawal(request: StarkWithdrawal) {
  if (request.kind !== 'handleZkp') throw Error('Unknown withdrawal method');
  const { withdraw_to, withdraw_amount, withdraw_asset, withdraw_reserve } = request.inputs;
  withdrawalAddress(withdraw_to);
  const gross = amount(withdraw_amount);
  if (!gross) throw Error('Expected a positive withdrawal');
  return {
    reserve: withdrawalAddress(withdraw_reserve),
    asset: withdrawalAddress(withdraw_asset),
    gross,
    capApplies: true as const,
  };
}

/** Read policy at one block. Keep the amount and recipient local. */
export async function quoteStarkWithdrawal(client: PublicClient, chamber: Address, request: StarkWithdrawal) {
  withdrawalAddress(chamber);
  const { reserve, asset, gross, capApplies } = withdrawal(request);
  const blockNumber = await client.getBlockNumber({ cacheTime: 0 });
  const base = { address: reserve, abi: reserveCalls, blockNumber };
  const [paused, cap, feeBps, denominator, vault] = await Promise.all([
    client.readContract({ address: chamber, abi: chamberCalls, functionName: 'spendsPaused', blockNumber }),
    client.readContract({ ...base, functionName: 'assetMaxAmount', args: [asset] }),
    client.readContract({ ...base, functionName: 'feeBps' }),
    client.readContract({ ...base, functionName: 'FEE_DENOMINATOR' }),
    client.readContract({ ...base, functionName: 'feeVault' }),
  ]);
  if (paused) throw Error('Spends are paused');
  if (cap && gross > cap) throw Error('Withdrawal exceeds the reserve cap');
  if (!denominator || feeBps > denominator) throw Error('Invalid reserve fee');
  if (feeBps && vault === zeroAddress) throw Error('Reserve fee vault is missing');
  const fee = (gross * feeBps) / denominator;
  return { blockNumber, cap, capApplies, feeBps, gross, fee, net: gross - fee };
}
